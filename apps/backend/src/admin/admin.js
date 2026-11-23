"use strict";
/*
 * ZoAssist Operations Console — runtime.
 *
 * Security model
 *  - Served as an external script under `script-src 'self'; script-src-attr 'none'`; the page has
 *    no inline handlers and no inline styles. Controls declare data-action / data-input-action /
 *    data-change-action / data-submit-action and are dispatched through the frozen allowlists below.
 *  - All markup is produced by the `h` tagged template, which HTML-escapes every interpolation
 *    unless it is an explicit `raw()` fragment produced by this file. `setHtml` is the only
 *    innerHTML sink. URLs pass through `safeUrl`.
 *  - The server is authoritative: the console only renders server data and calls authorised
 *    endpoints; it never derives lifecycle or financial state locally. Missing data is shown as
 *    missing ("—"), never filled with defaults.
 *
 * Data freshness
 *  - The active view may poll; polling pauses while the tab is hidden, never overlaps, backs off
 *    after failures, and stale or out-of-order responses are discarded by sequence number.
 */

// ── 1. Escaping & templating ────────────────────────────────────────────────
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function safeUrl(url) {
  if (!url) return '#';
  const trimmed = String(url).trim();
  if (/^(https?:|\/)/i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return '#';
}
const HEADERS_BASE = Object.freeze({ "Content-Type": "application/json" });

const RAW = Symbol("raw");
function raw(s) { return { [RAW]: String(s ?? "") }; }
function isRaw(v) { return v !== null && typeof v === "object" && RAW in v; }
function toHtml(v) {
  if (v === null || v === undefined || v === false) return "";
  if (Array.isArray(v)) return v.map(toHtml).join("");
  if (isRaw(v)) return v[RAW];
  return escapeHtml(v);
}
/** Tagged template: every `${value}` is escaped unless it is a raw() fragment. */
function h(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += toHtml(values[i]) + strings[i + 1];
  return raw(out);
}
/** The single HTML sink. */
function setHtml(el, fragment) {
  if (!el) return;
  el.innerHTML = toHtml(fragment);
  applyGeometry(el);
}
/** Attribute string binding a control to an allowlisted action with JSON args. */
function act(name, ...args) {
  return raw(`data-action="${escapeHtml(name)}" data-args="${escapeHtml(JSON.stringify(args))}"`);
}
function icon(name, cls = "icon") {
  return raw(`<svg class="${escapeHtml(cls)}" aria-hidden="true"><use href="#i-${escapeHtml(name)}"/></svg>`);
}
/** Bars are sized through the CSSOM (CSP-safe) from data-pct attributes after render. */
function applyGeometry(root) {
  root.querySelectorAll("[data-pct]").forEach((el) => {
    const pct = Math.max(0, Math.min(100, Number(el.getAttribute("data-pct")) || 0));
    el.style.width = pct + "%";
  });
}

// ── 2. Formatting ───────────────────────────────────────────────────────────
const IST = "Asia/Kolkata";
const NUM = new Intl.NumberFormat("en-IN");
const INR0 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const INR2 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DT = new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const D = new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "2-digit", month: "short", year: "numeric" });
const T = new Intl.DateTimeFormat("en-IN", { timeZone: IST, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const DASH = "—";

function isNum(v) { return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)); }
/** Exact INR from integer paise: whole rupees without decimals, otherwise two decimals. */
function inr(paise) {
  if (!isNum(paise)) return DASH;
  const p = Math.round(Number(paise));
  return (p % 100 === 0 ? INR0 : INR2).format(p / 100);
}
function inr2(paise) { return isNum(paise) ? INR2.format(Math.round(Number(paise)) / 100) : DASH; }
function num(n) { return isNum(n) ? NUM.format(Number(n)) : DASH; }
function toDate(v) { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; }
function fmtDateTime(v) { const d = toDate(v); return d ? DT.format(d) : DASH; }
function fmtDate(v) { const d = toDate(v); return d ? D.format(d) : DASH; }
function fmtTime(v) { const d = toDate(v); return d ? T.format(d) : DASH; }
function relTime(v) {
  const d = toDate(v);
  if (!d) return DASH;
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  const abs = Math.abs(s);
  const suffix = s >= 0 ? "ago" : "from now";
  if (abs < 45) return s >= 0 ? "just now" : "in a moment";
  if (abs < 3600) return `${Math.round(abs / 60)} min ${suffix}`;
  if (abs < 86400) return `${Math.round(abs / 3600)} h ${suffix}`;
  return `${Math.round(abs / 86400)} d ${suffix}`;
}
const LABELS = {
  PENDING_PAYMENT: "Pending payment", PARTNER_ASSIGNED: "Assigned", PARTNER_EN_ROUTE: "En route",
  PARTNER_ARRIVED: "Arrived", IN_PROGRESS: "In progress", ASSIGNMENT_FAILED: "Dispatch failed",
  REFUND_PENDING: "Refund pending", PASS_COVERED: "Pass covered", ORDER_CREATED: "Order created",
  UNDER_REVIEW: "Under review", ADDITIONAL_INFO_REQUIRED: "Info required", NOT_SUBMITTED: "Not submitted",
  PENDING_VERIFICATION: "Pending verification", FIXED_AMOUNT: "Fixed amount", FIRST_ELIGIBLE_DEVICE: "First eligible device",
  ACTIVITY_BASED: "Activity based", COMPLETION_REQUESTED: "Completion requested",
};
function label(v) {
  if (v === null || v === undefined || v === "") return DASH;
  const s = String(v);
  if (LABELS[s]) return LABELS[s];
  return s.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

const TONES = {
  booking: { PENDING_PAYMENT: "warn", CONFIRMED: "info", PARTNER_ASSIGNED: "violet", PARTNER_EN_ROUTE: "violet", PARTNER_ARRIVED: "brand", IN_PROGRESS: "brand", COMPLETED: "ok", CANCELLED: "neutral", ASSIGNMENT_FAILED: "bad", REFUND_PENDING: "warn", REFUNDED: "neutral" },
  bookingPayment: { PAID: "ok", PASS_COVERED: "info", WAIVED: "violet", PENDING: "warn", REFUNDED: "neutral", FAILED: "bad" },
  payment: { CAPTURED: "ok", AUTHORIZED: "info", ORDER_CREATED: "warn", FAILED: "bad", REFUNDED: "neutral" },
  refund: { NONE: "neutral", REQUESTED: "warn", PROCESSING: "warn", COMPLETED: "ok", FAILED: "bad" },
  partner: { APPROVED: "ok", SUBMITTED: "info", UNDER_REVIEW: "info", ADDITIONAL_INFO_REQUIRED: "warn", DRAFT: "neutral", SUSPENDED: "bad", REJECTED: "bad" },
  duty: { AVAILABLE: "ok", BUSY: "info", OFFLINE: "neutral" },
  payout: { PENDING: "warn", PROCESSING: "info", PAID: "ok", FAILED: "bad" },
  ticket: { OPEN: "warn", IN_PROGRESS: "info", RESOLVED: "ok", CLOSED: "neutral" },
  priority: { URGENT: "bad", HIGH: "warn", MEDIUM: "info", LOW: "neutral" },
  kyc: { VERIFIED: "ok", PENDING: "warn", PENDING_VERIFICATION: "warn", REJECTED: "bad", NOT_SUBMITTED: "neutral", CLEARED: "ok" },
  assignment: { OFFERED: "warn", ASSIGNED: "violet", ACCEPTED: "violet", EN_ROUTE: "violet", ARRIVED: "brand", IN_PROGRESS: "brand", COMPLETED: "ok", CANCELLED: "neutral", REJECTED: "bad", EXPIRED: "bad" },
  incident: { REPORTED: "bad", ACKNOWLEDGED: "warn", INVESTIGATING: "info", RESOLVED: "ok", FALSE_ALARM: "neutral" },
  generic: { ACTIVE: "ok", CONFIRMED: "ok", PENDING_APPROVAL: "warn", PAUSED: "warn", CANCELLED: "neutral", EXPIRED: "neutral", REVOKED: "bad" },
};
function badge(value, domain, text) {
  if (value === null || value === undefined || value === "") return h`<span class="badge plain">${DASH}</span>`;
  const tone = (TONES[domain] || {})[value] || "neutral";
  return h`<span class="badge" data-tone="${tone}">${text ?? label(value)}</span>`;
}
function addressLine(a) {
  if (!a) return DASH;
  const parts = [a.flatOrHouse, a.societyOrBuilding, a.streetAddress, a.locality, a.city].filter(Boolean);
  return parts.length ? parts.join(", ") : DASH;
}
function localityOf(a) {
  if (!a) return { main: DASH, sub: "" };
  return { main: a.locality || a.societyOrBuilding || DASH, sub: [a.city, a.pinCode].filter(Boolean).join(" · ") };
}
function itemsSummary(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return DASH;
  return list.map((i) => `${i.serviceName || i.serviceId || "Service"}${i.taskOptionName ? ` · ${i.taskOptionName}` : ""}${i.qty > 1 ? ` ×${i.qty}` : ""}`).join(", ");
}

// ── 3. Credentials & session ────────────────────────────────────────────────
const KEY_STORAGE = "zoassist_admin_key";
const SIGNED_OUT = "zoassist_admin_signed_out";
function ssGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch {} }
function ssDel(k) { try { sessionStorage.removeItem(k); } catch {} }

function readAdminKey() {
  const params = new URLSearchParams(window.location.search);
  const urlKey = params.get("key");
  if (urlKey) {
    ssSet(KEY_STORAGE, urlKey);
    ssDel(SIGNED_OUT);
    params.delete("key");
    const qstr = params.toString();
    history.replaceState(null, "", window.location.pathname + (qstr ? "?" + qstr : "") + window.location.hash);
    return urlKey;
  }
  const stored = ssGet(KEY_STORAGE);
  if (stored) return stored;
  try { localStorage.removeItem(KEY_STORAGE); } catch {}
  if (ssGet(SIGNED_OUT)) return null;
  return (typeof window.__ADMIN_KEY__ === "string" && window.__ADMIN_KEY__) ? window.__ADMIN_KEY__ : null;
}

const session = { key: null, uid: null, role: null, permissions: new Set() };
function can(perm) { return session.permissions.has("admin:all") || session.permissions.has(perm); }

// ── 4. API client ───────────────────────────────────────────────────────────
class ApiError extends Error {
  constructor(kind, status, message, body) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.body = body || null;
    this.code = body && body.code ? body.code : null;
  }
}
const REQUEST_TIMEOUT_MS = 15000;
const ERROR_COPY = {
  network: "The backend is unreachable. Check your connection; the console will retry.",
  timeout: "The request timed out. The backend may be overloaded; retry in a moment.",
  auth: "Your admin session is not valid. Sign in again.",
  forbidden: "Your admin role does not have permission for this action.",
  notFound: "The record no longer exists.",
  rateLimit: "Too many requests. Wait a moment and retry.",
  unavailable: "The database or backend is not ready. Retry shortly.",
  gateway: "The payment provider did not accept the request. Nothing was recorded; you can retry.",
  server: "The server failed to complete the request. Retry shortly.",
};
function classify(status) {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 404) return "notFound";
  if (status === 409) return "conflict";
  if (status === 429) return "rateLimit";
  if (status === 400 || status === 422) return "validation";
  if (status === 502) return "gateway";
  if (status === 503) return "unavailable";
  return "server";
}

async function api(path, opts = {}) {
  const { method = "GET", body, timeoutMs = REQUEST_TIMEOUT_MS } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = { ...HEADERS_BASE };
  if (session.key) headers["x-admin-key"] = session.key;
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, cache: "no-store" });
  } catch (err) {
    const kind = err && err.name === "AbortError" ? "timeout" : "network";
    health.reportApi(false);
    throw new ApiError(kind, 0, ERROR_COPY[kind]);
  } finally {
    clearTimeout(timer);
  }
  health.reportApi(true);
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  if (!res.ok) {
    const kind = classify(res.status);
    const serverMsg = json && typeof json.error === "string" ? json.error : "";
    // 4xx messages are written for operators; 5xx details are never shown.
    const message = res.status >= 500 ? (ERROR_COPY[kind] || ERROR_COPY.server) : (serverMsg || ERROR_COPY[kind] || `Request failed (${res.status}).`);
    const error = new ApiError(kind, res.status, message, json);
    if (kind === "auth") onAuthLost();
    throw error;
  }
  return json || {};
}
const GET = (p) => api(p);
const POST = (p, body = {}) => api(p, { method: "POST", body });
const PUT = (p, body = {}) => api(p, { method: "PUT", body });
const PATCH = (p, body = {}) => api(p, { method: "PATCH", body });
const DEL = (p) => api(p, { method: "DELETE" });
const enc = encodeURIComponent;
function qs(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== "" && v !== "ALL") p.set(k, String(v));
  const s = p.toString();
  return s ? "?" + s : "";
}

// ── 5. Health & sync indicators ─────────────────────────────────────────────
function setChip(id, state, text, title) {
  const el = document.getElementById(id);
  if (!el) return;
  el.dataset.state = state;
  const lbl = el.querySelector(".label");
  if (lbl) lbl.textContent = text;
  if (title) el.title = title;
}
const health = {
  apiOk: null,
  timer: null,
  inFlight: false,
  reportApi(ok) {
    if (this.apiOk === ok) return;
    this.apiOk = ok;
    setChip("chip-api", ok ? "ok" : "bad", ok ? "API" : "API offline", ok ? "Backend API reachable" : "Backend API unreachable");
  },
  async probe() {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 8000);
      const res = await fetch("/v1/ready", { signal: controller.signal, cache: "no-store" });
      clearTimeout(t);
      const body = await res.json().catch(() => ({}));
      const db = body && body.checks && body.checks.database;
      this.reportApi(true);
      const ok = Boolean(res.ok && db && db.connected && typeof db.pingMs === "number");
      setChip("chip-db", ok ? "ok" : "bad", ok ? `DB ${db.pingMs} ms` : "DB unavailable", ok ? `Database ping ${db.pingMs} ms at ${fmtTime(new Date())} IST` : "Readiness probe reports the database is not ready");
    } catch {
      this.reportApi(false);
      setChip("chip-db", "checking", "DB unknown", "Cannot reach the backend to check the database");
    } finally {
      this.inFlight = false;
    }
  },
  start() {
    this.probe();
    clearInterval(this.timer);
    this.timer = setInterval(() => { if (!document.hidden) this.probe(); }, 30000);
  },
};

const sync = {
  lastAt: null,
  failed: false,
  staleAfterMs: 120000,
  mark(ok) {
    if (ok) { this.lastAt = Date.now(); this.failed = false; } else { this.failed = true; }
    this.render();
  },
  reset(staleAfterMs) { this.lastAt = null; this.failed = false; this.staleAfterMs = staleAfterMs; this.render(); },
  isStale() { return this.lastAt !== null && Date.now() - this.lastAt > this.staleAfterMs; },
  render() {
    if (this.failed && this.lastAt) setChip("chip-sync", "bad", `Sync failed · last ${fmtTime(this.lastAt)}`, "The latest refresh failed; showing the last successful data");
    else if (this.failed) setChip("chip-sync", "bad", "Sync failed", "This view could not load server data");
    else if (!this.lastAt) setChip("chip-sync", "checking", "Syncing…", "Loading server data");
    else if (this.isStale()) setChip("chip-sync", "warn", `Stale · ${fmtTime(this.lastAt)}`, "Data is older than the refresh interval");
    else setChip("chip-sync", "ok", `Synced ${fmtTime(this.lastAt)}`, "Last successful load of this view (IST)");
    document.querySelectorAll("[data-sync-note]").forEach((n) => {
      n.textContent = this.lastAt ? `Updated ${fmtTime(this.lastAt)} IST` : (this.failed ? "Not loaded" : "Loading…");
      n.dataset.stale = String(this.isStale() || this.failed);
    });
  },
};
setInterval(() => sync.render(), 10000);

// ── 5B. P0 Emergency Safety Siren & Live SLA Engine (Stage 78 / Master Spec Part 20.2) ──
function formatSlaCountdown(triggeredAtMs, targetSeconds = 300) {
  const now = Date.now();
  const elapsed = Math.max(0, Math.floor((now - triggeredAtMs) / 1000));
  const remaining = targetSeconds - elapsed;
  if (remaining > 0) {
    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    return {
      text: `${mins > 0 ? `${mins}m ` : ""}${secs}s left`,
      isOverdue: false,
      tone: remaining < 60 ? "bad" : "warn",
    };
  }
  const overdue = Math.abs(remaining);
  const mins = Math.floor(overdue / 60);
  const secs = overdue % 60;
  return {
    text: `OVERDUE · ${mins > 0 ? `${mins}m ` : ""}${secs}s past SLA`,
    isOverdue: true,
    tone: "bad",
  };
}

const safetyMonitor = {
  activeP0Count: 0,
  escalatedCount: 0,
  isMuted: sessionStorage.getItem("zoassist_admin_siren_muted") === "true",
  audioCtx: null,
  oscillator: null,
  gainNode: null,
  sirenInterval: null,
  isToneHigh: false,
  timer: null,

  initAudio() {
    if (this.audioCtx) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
      }
    } catch {}
  },

  async startSiren() {
    if (this.isMuted) return;
    this.initAudio();
    if (!this.audioCtx) return;
    if (this.audioCtx.state === "suspended") {
      // AudioContext needs user gesture to resume in browser environments
      return;
    }
    if (this.oscillator) return; // already sounding

    try {
      this.oscillator = this.audioCtx.createOscillator();
      this.gainNode = this.audioCtx.createGain();
      this.oscillator.type = "sine";
      this.oscillator.frequency.setValueAtTime(880, this.audioCtx.currentTime); // A5
      this.gainNode.gain.setValueAtTime(0.08, this.audioCtx.currentTime);
      this.oscillator.connect(this.gainNode);
      this.gainNode.connect(this.audioCtx.destination);
      this.oscillator.start();

      this.isToneHigh = true;
      this.sirenInterval = setInterval(() => {
        if (!this.oscillator || !this.audioCtx) return;
        this.isToneHigh = !this.isToneHigh;
        const targetFreq = this.isToneHigh ? 880 : 659.25; // A5 / E5 dual-tone emergency siren
        this.oscillator.frequency.cancelScheduledValues(this.audioCtx.currentTime);
        this.oscillator.frequency.linearRampToValueAtTime(targetFreq, this.audioCtx.currentTime + 0.15);
      }, 400);
    } catch {}
  },

  stopSiren() {
    if (this.sirenInterval) {
      clearInterval(this.sirenInterval);
      this.sirenInterval = null;
    }
    if (this.oscillator) {
      try {
        if (this.gainNode && this.audioCtx) {
          this.gainNode.gain.setValueAtTime(0, this.audioCtx.currentTime);
        }
        this.oscillator.stop();
        this.oscillator.disconnect();
      } catch {}
      this.oscillator = null;
      this.gainNode = null;
    }
  },

  toggleMute() {
    this.isMuted = !this.isMuted;
    sessionStorage.setItem("zoassist_admin_siren_muted", String(this.isMuted));
    if (this.isMuted) {
      this.stopSiren();
    } else if (this.activeP0Count > 0) {
      this.startSiren();
    }
    this.renderBeacon();
  },

  update(telemetry) {
    if (!telemetry) return;
    this.activeP0Count = Number(telemetry.unacknowledgedP0Count) || 0;
    this.escalatedCount = Number(telemetry.escalatedCount) || 0;
    this.renderBeacon();
    if (this.activeP0Count > 0 && !this.isMuted) {
      this.startSiren();
    } else {
      this.stopSiren();
    }
  },

  async probe() {
    if (!session.key || !canView("safety")) return;
    try {
      const res = await GET("/v1/admin/safety/incidents" + qs({ status: "REPORTED", limit: 1 }));
      if (res && res.telemetry) {
        this.update(res.telemetry);
        setNavCount("safety", Number((res.pagination || {}).total) || 0);
      }
    } catch {}
  },

  start() {
    this.probe();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!document.hidden) this.probe();
    }, 10000);
  },

  renderBeacon() {
    const container = document.getElementById("p0-siren-container");
    if (!container) return;
    if (this.activeP0Count === 0) {
      container.hidden = true;
      setHtml(container, "");
      document.title = "ZoAssist Operations";
      return;
    }

    container.hidden = false;
    const isEscalated = this.escalatedCount > 0;
    document.title = `🚨 [P0 EMERGENCY: ${this.activeP0Count}] ZoAssist Operations`;

    setHtml(container, h`
      <div class="p0-siren-beacon ${isEscalated ? "is-escalated" : ""}" role="alert">
        <span class="siren-icon" aria-hidden="true">🚨</span>
        <span ${act("navigate", "safety")}>
          <strong>P0 SOS (${num(this.activeP0Count)})</strong>
          ${isEscalated ? h` · <span class="badge" data-tone="bad">SLA BREACHED</span>` : " · Immediate Action Required"}
        </span>
        <button type="button" class="siren-mute-btn" ${act("toggleSirenMute")} title="${this.isMuted ? "Unmute siren sound" : "Mute siren sound"}">
          ${this.isMuted ? "🔇 Unmute" : "🔊 Mute"}
        </button>
      </div>
    `);
  }
};

document.addEventListener("click", () => {
  if (safetyMonitor.audioCtx && safetyMonitor.audioCtx.state === "suspended") {
    safetyMonitor.audioCtx.resume().then(() => {
      if (safetyMonitor.activeP0Count > 0 && !safetyMonitor.isMuted) {
        safetyMonitor.startSiren();
      }
    });
  } else if (!safetyMonitor.audioCtx && safetyMonitor.activeP0Count > 0 && !safetyMonitor.isMuted) {
    safetyMonitor.startSiren();
  }
});

setInterval(() => {
  document.querySelectorAll("[data-sla-timer]").forEach((el) => {
    const triggeredAt = Number(el.dataset.triggeredAt);
    const targetSeconds = Number(el.dataset.targetSeconds) || 300;
    if (!triggeredAt) return;
    const { text, tone } = formatSlaCountdown(triggeredAt, targetSeconds);
    el.textContent = text;
    el.dataset.tone = tone;
  });
}, 1000);

// ── 6. UI primitives ────────────────────────────────────────────────────────
function stateLoading(rows = 4) {
  return h`<div class="card-body" aria-busy="true">${Array.from({ length: rows }, () => h`<div class="lines"><span class="skeleton w80"></span><span class="skeleton w40"></span></div><br>`)}</div>`;
}
function stateEmpty(title, text) {
  return h`<div class="state">${icon("inbox")}<h3>${title}</h3>${text ? h`<p>${text}</p>` : ""}</div>`;
}
function stateError(err, retryAction) {
  const msg = err && err.message ? err.message : "Something went wrong.";
  return h`<div class="state error" role="alert">${icon("alert")}<h3>${err && err.kind === "forbidden" ? "No access" : "Could not load"}</h3><p>${msg}</p>${retryAction ? h`<button class="btn btn-sm" type="button" ${act(retryAction)}>Retry</button>` : ""}</div>`;
}
function notice(tone, title, text) {
  return h`<div class="notice" data-tone="${tone}">${icon(tone === "info" ? "info" : "alert")}<div><strong>${title}</strong>${text ? h` ${text}` : ""}</div></div>`;
}
function kpi(lbl, value, hint, opts = {}) {
  const linked = Boolean(opts.action);
  return h`<div class="kpi${linked ? " is-link" : ""}" data-tone="${opts.tone || ""}" ${linked ? act(opts.action, ...(opts.args || [])) : ""}${linked ? raw(' role="button" tabindex="0"') : ""}>
    <div class="kpi-label">${lbl}</div><div class="kpi-value${opts.small ? " sm" : ""}">${value}</div>${hint ? h`<div class="kpi-hint">${hint}</div>` : ""}</div>`;
}
function kpiSkeletons(n) {
  return Array.from({ length: n }, () => h`<div class="kpi"><span class="skeleton w60"></span><span class="skeleton lg"></span></div>`);
}
function btn(text, action, args = [], o = {}) {
  const allowed = !o.perm || can(o.perm);
  const cls = `btn${o.tone ? " btn-" + o.tone : ""}${o.size === "sm" ? " btn-sm" : ""}`;
  const title = !allowed ? `Requires permission: ${o.perm}` : (o.title || "");
  return h`<button class="${cls}" type="button" ${act(action, ...args)}${allowed ? "" : raw(' aria-disabled="true"')} title="${title}">${o.icon ? icon(o.icon, "icon icon-sm") : ""}<span>${text}</span></button>`;
}
function cardHead(title, sub, actions) {
  return h`<div class="card-head"><div><h2 class="card-title">${title}</h2>${sub ? h`<p class="card-sub">${sub}</p>` : ""}</div>${actions ? h`<div class="page-actions">${actions}</div>` : ""}</div>`;
}
function seg(action, currentValue, options) {
  return h`<div class="seg" role="group">${options.map(([value, text]) => h`<button type="button" aria-pressed="${String(value === currentValue)}" ${act(action, value)}>${text}</button>`)}</div>`;
}
function selectEl(changeAction, currentValue, options, aria) {
  return h`<select class="select" data-change-action="${changeAction}" aria-label="${aria}">${options.map(([v, t]) => h`<option value="${v}"${v === currentValue ? raw(" selected") : ""}>${t}</option>`)}</select>`;
}
function searchBox(inputAction, value, placeholder) {
  return h`<label class="search grow">${icon("search", "icon icon-sm")}<span class="sr-only">${placeholder}</span><input class="input" type="search" data-input-action="${inputAction}" value="${value || ""}" placeholder="${placeholder}" autocomplete="off"></label>`;
}

/**
 * Table renderer. columns: [{ label, align?, sort?, render(row) }].
 * sort: { key, dir, action } enables sortable headers for columns with `sort`.
 */
function table(columns, rows, o = {}) {
  if (!rows.length) return o.empty || stateEmpty("Nothing here yet", "");
  const head = columns.map((c) => {
    const ariaSort = o.sort && c.sort && o.sort.key === c.sort ? (o.sort.dir === "asc" ? "ascending" : "descending") : null;
    const content = o.sort && c.sort ? h`<button class="sort" type="button" ${act(o.sort.action, c.sort)}>${c.label}</button>` : c.label;
    return h`<th scope="col" class="${c.align === "right" ? "right" : ""}"${ariaSort ? raw(` aria-sort="${ariaSort}"`) : ""}>${content}</th>`;
  });
  const body = rows.map((r) => {
    const rowAttrs = o.rowAction ? h` class="row-link" tabindex="0" ${act(o.rowAction, o.rowArg(r))}` : raw("");
    return h`<tr${rowAttrs}>${columns.map((c) => h`<td class="${c.align === "right" ? "right" : ""}">${c.render(r)}</td>`)}</tr>`;
  });
  return h`<div class="table-wrap"><table class="table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function pager(p, action) {
  if (!p || !p.total) return "";
  const limit = p.limit || 25;
  const page = p.page || 1;
  const totalPages = Math.max(1, p.totalPages || Math.ceil(p.total / limit));
  const from = (page - 1) * limit + 1;
  const to = Math.min(p.total, page * limit);
  return h`<div class="pager"><span>${num(from)}–${num(to)} of ${num(p.total)}</span><div class="btns">
    <button class="btn btn-sm" type="button" ${act(action, page - 1)}${page <= 1 ? raw(" disabled") : ""}>Previous</button>
    <button class="btn btn-sm" type="button" ${act(action, page + 1)}${page >= totalPages ? raw(" disabled") : ""}>Next</button></div></div>`;
}
function cell(main, sub, mono) {
  return h`<div class="cell-main${mono ? " mono" : ""}">${main === null || main === undefined || main === "" ? DASH : main}</div>${sub ? h`<div class="cell-sub">${sub}</div>` : ""}`;
}
function kv(pairs) {
  return h`<dl class="kv">${pairs.filter(Boolean).map(([k, v]) => h`<dt>${k}</dt><dd>${v === null || v === undefined || v === "" ? DASH : v}</dd>`)}</dl>`;
}
function section(title, body) {
  return h`<section class="section"><h3 class="section-title">${title}</h3>${body}</section>`;
}
function bars(rows) {
  const max = Math.max(1, ...rows.map((r) => Number(r.value) || 0));
  return h`<div class="bars">${rows.map((r) => h`<div class="bar-row"><span class="truncate" title="${r.label}">${r.label}</span><div class="bar-track"><div class="bar-fill" data-tone="${r.tone || ""}" data-pct="${((Number(r.value) || 0) / max) * 100}"></div></div><span class="right num strong">${num(r.value)}</span></div>`)}</div>`;
}

// Toasts
function toast(message, tone = "ok") {
  const root = document.getElementById("toasts");
  if (!root) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.dataset.tone = tone;
  el.setAttribute("role", tone === "bad" ? "alert" : "status");
  setHtml(el, h`${icon(tone === "bad" ? "alert" : tone === "info" ? "info" : "check")}<div>${message}</div>`);
  root.appendChild(el);
  setTimeout(() => el.remove(), tone === "bad" ? 9000 : 5000);
}
function toastError(err, prefix) {
  toast(prefix ? `${prefix}: ${err.message}` : err.message, "bad");
}

// Drawer & dialog
const overlay = { kind: null, token: 0, restoreFocus: null, onSubmit: null };
function closeOverlay() {
  const root = document.getElementById("overlay-root");
  if (root) root.textContent = "";
  overlay.kind = null;
  overlay.onSubmit = null;
  overlay.token++;
  if (overlay.restoreFocus && document.contains(overlay.restoreFocus)) overlay.restoreFocus.focus();
  overlay.restoreFocus = null;
}
function openDrawer(title, subtitle, bodyFrag, footFrag) {
  const root = document.getElementById("overlay-root");
  if (!overlay.kind) overlay.restoreFocus = document.activeElement;
  overlay.kind = "drawer";
  overlay.token++;
  setHtml(root, h`<div class="scrim" data-action="closeOverlay"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabindex="-1">
      <div class="drawer-head"><div><h2 id="drawer-title">${title}</h2><div class="small muted" id="drawer-sub">${subtitle || ""}</div></div>
        <button class="btn btn-ghost btn-icon" type="button" data-action="closeOverlay" aria-label="Close">${icon("x")}</button></div>
      <div class="drawer-body" id="drawer-body">${bodyFrag || stateLoading(5)}</div>
      <div class="drawer-foot" id="drawer-foot"${footFrag ? "" : raw(" hidden")}>${footFrag || ""}</div>
    </aside>`);
  root.querySelector(".drawer").focus();
  return overlay.token;
}
function updateDrawer(token, bodyFrag, footFrag, subtitle) {
  if (token !== overlay.token || !document.getElementById("drawer-body")) return false;
  setHtml(document.getElementById("drawer-body"), bodyFrag);
  const foot = document.getElementById("drawer-foot");
  if (footFrag) { setHtml(foot, footFrag); foot.hidden = false; } else { foot.hidden = true; }
  if (subtitle !== undefined) { const sub = document.getElementById("drawer-sub"); if (sub) sub.textContent = subtitle; }
  return true;
}
/**
 * Form dialog layered above any open drawer. onSubmit(values) may throw; the dialog then stays
 * open and shows the message. Submission is guarded against double submission.
 */
function openDialog({ title, body, submitLabel = "Save", tone = "primary", wide = false, tabs = null, onSubmit }) {
  const root = document.getElementById("overlay-root");
  const existing = document.getElementById("dialog-layer");
  if (existing) existing.remove();
  if (!overlay.kind) overlay.restoreFocus = document.activeElement;
  overlay.kind = overlay.kind || "dialog";
  overlay.onSubmit = onSubmit;
  const layer = document.createElement("div");
  layer.className = "dialog-layer";
  layer.id = "dialog-layer";
  const wideClass = wide === "max-wide" ? " max-wide" : wide === "x-wide" ? " x-wide" : wide ? " wide" : "";
  const tabsFrag = Array.isArray(tabs) && tabs.length > 0
    ? h`<div class="dialog-tabs">${tabs.map((t, idx) => h`<button type="button" class="dialog-tab${idx === 0 ? " is-active" : ""}" ${act("dialogTab", t.id)}>${t.label}</button>`)}</div>`
    : "";
  setHtml(layer, h`<div class="scrim" data-action="closeDialog"></div>
    <form class="dialog${wideClass}" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit-action="dialogSubmit" novalidate>
      <div class="dialog-head"><h2 id="dialog-title">${title}</h2><button class="btn btn-ghost btn-icon" type="button" data-action="closeDialog" aria-label="Close">${icon("x")}</button></div>
      ${tabsFrag}
      <div class="dialog-body">${body}<div class="notice" data-tone="bad" id="dialog-error" role="alert" hidden></div></div>
      <div class="dialog-foot"><button class="btn" type="button" data-action="closeDialog">Cancel</button><button class="btn btn-${tone}" type="submit" id="dialog-submit">${submitLabel}</button></div>
    </form>`);
  root.appendChild(layer);
  const first = layer.querySelector("input:not([type=hidden]):not([disabled]), select, textarea");
  (first || layer.querySelector("#dialog-submit")).focus();
}
function dialogTab(tabId) {
  const dialog = document.querySelector(".dialog");
  if (!dialog) return;
  dialog.querySelectorAll(".dialog-tab").forEach((tab) => {
    const isCurrent = tab.getAttribute("data-args") === JSON.stringify([tabId]);
    tab.classList.toggle("is-active", isCurrent);
  });
  dialog.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.hidden = panel.dataset.tab !== tabId;
  });
}
function closeDialog() {
  const layer = document.getElementById("dialog-layer");
  if (layer) layer.remove();
  overlay.onSubmit = null;
  if (document.querySelector("#overlay-root .drawer")) { overlay.kind = "drawer"; return; }
  closeOverlay();
}
async function dialogSubmit(form) {
  if (!overlay.onSubmit || form.dataset.busy === "true") return;
  const submit = form.querySelector("#dialog-submit");
  const errBox = form.querySelector("#dialog-error");
  const values = {};
  new FormData(form).forEach((v, k) => { values[k] = typeof v === "string" ? v.trim() : v; });
  form.querySelectorAll("select:not([multiple])").forEach((sel) => { values[sel.name] = sel.value; });
  form.querySelectorAll("input[type=checkbox]").forEach((c) => { values[c.name] = c.checked; });
  form.dataset.busy = "true";
  submit.classList.add("is-busy");
  submit.disabled = true;
  errBox.hidden = true;
  const handler = overlay.onSubmit;
  try {
    await handler(values);
    closeDialog();
  } catch (err) {
    errBox.hidden = false;
    setHtml(errBox, h`${icon("alert")}<div>${err && err.message ? err.message : String(err)}</div>`);
  } finally {
    form.dataset.busy = "false";
    submit.classList.remove("is-busy");
    submit.disabled = false;
  }
}
/** Validation error raised by dialog handlers before any request is sent. */
function invalid(message) { return new ApiError("validation", 0, message); }
function confirmAction({ title, message, confirmLabel = "Confirm", tone = "primary", reason, onConfirm }) {
  openDialog({
    title,
    submitLabel: confirmLabel,
    tone,
    body: h`<p>${message}</p>${reason ? h`<div class="field"><label for="dlg-reason">${reason.label}</label><textarea class="textarea" id="dlg-reason" name="reason" maxlength="300" placeholder="${reason.placeholder || ""}"></textarea>${reason.hint ? h`<div class="hint">${reason.hint}</div>` : ""}</div>` : ""}`,
    onSubmit: async (v) => {
      if (reason && reason.required && !v.reason) throw invalid("A reason is required.");
      await onConfirm(v);
    },
  });
}
function field(labelText, inputFrag, hint, span2) {
  return h`<label class="field${span2 ? " span-2" : ""}"><span class="label">${labelText}</span>${inputFrag}${hint ? h`<span class="hint">${hint}</span>` : ""}</label>`;
}
function inputEl(name, value, o = {}) {
  return h`<input class="input" name="${name}" type="${o.type || "text"}" value="${value ?? ""}"${o.placeholder ? raw(` placeholder="${escapeHtml(o.placeholder)}"`) : ""}${o.step ? raw(` step="${escapeHtml(o.step)}"`) : ""}${o.min !== undefined ? raw(` min="${escapeHtml(o.min)}"`) : ""}${o.required ? raw(" required") : ""} autocomplete="off">`;
}
function selectField(name, value, options) {
  return h`<select class="select" name="${name}">${options.map(([v, t]) => h`<option value="${v}"${String(v) === String(value) ? raw(" selected") : ""}>${t}</option>`)}</select>`;
}
function checkField(name, checked, text, hint) {
  return h`<label class="check"><input type="checkbox" name="${name}"${checked ? raw(" checked") : ""}><span><span class="strong">${text}</span>${hint ? h`<br><span class="small muted">${hint}</span>` : ""}</span></label>`;
}
/** Parses a rupee string into exact integer paise, or throws a validation error. */
function rupeesToPaise(value, fieldName, { allowZero = true } = {}) {
  const s = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw invalid(`${fieldName} must be an amount in rupees with at most two decimals.`);
  const [r, p = ""] = s.split(".");
  const paise = Number(r) * 100 + Number((p + "00").slice(0, 2));
  if (!allowZero && paise === 0) throw invalid(`${fieldName} must be greater than zero.`);
  return paise;
}
function intField(value, fieldName, { min = 0, max = 1e9, optional = false } = {}) {
  const s = String(value ?? "").trim();
  if (!s && optional) return null;
  if (!/^\d+$/.test(s)) throw invalid(`${fieldName} must be a whole number.`);
  const n = Number(s);
  if (n < min || n > max) throw invalid(`${fieldName} must be between ${min} and ${max}.`);
  return n;
}

// ── 7. Router, views, polling ───────────────────────────────────────────────
const VIEWS = {};
const ROUTES = [
  { id: "overview", group: "Operate", title: "Overview", icon: "grid", perm: "overview:read" },
  { id: "analytics", group: "Operate", title: "Analytics & KPIs", icon: "activity", perm: "overview:read" },
  { id: "bookings", group: "Operate", title: "Bookings & Dispatch", icon: "calendar", perm: "dispatch:read" },
  { id: "live", group: "Operate", title: "Live Operations", icon: "activity", perm: "dispatch:read" },
  { id: "safety", group: "Operate", title: "Safety Incidents", icon: "alert", perm: "support:read" },
  { id: "customers", group: "People", title: "Customers", icon: "users", perm: "support:read" },
  { id: "partners", group: "People", title: "Workers & Partners", icon: "briefcase", perm: "partners:read" },
  { id: "support", group: "People", title: "Support & Reviews", icon: "buoy", perm: "support:read" },
  { id: "catalogue", group: "Catalogue", title: "Service Catalogue", icon: "layers", perm: "catalogue:read" },
  { id: "pricing", group: "Catalogue", title: "Pricing & Availability", icon: "tag", perm: "catalogue:read" },
  { id: "plans", group: "Catalogue", title: "Plans & Subscriptions", icon: "repeat", perm: "subscriptions:read" },
  { id: "areas", group: "Catalogue", title: "Service Areas", icon: "map", perm: "service_areas:read" },
  { id: "finance", group: "Money", title: "Payments & Finance", icon: "wallet", perm: "finance:read" },
  { id: "refunds", group: "Money", title: "Refunds & Reconciliation", icon: "undo", perm: "finance:read" },
  { id: "promotions", group: "Growth", title: "Coupons & Promotions", icon: "percent", perm: "promotions:read" },
  { id: "banners", group: "Growth", title: "Banners & Content", icon: "image", perm: "promotions:read" },
  { id: "security", group: "Trust & system", title: "Device Sessions & Security", icon: "shield", perm: "support:read" },
  { id: "audit", group: "Trust & system", title: "Audit Logs", icon: "file", perm: "audit:read" },
  { id: "system", group: "Trust & system", title: "System Health", icon: "server", perm: "overview:read" },
  { id: "settings", group: "Trust & system", title: "Settings", icon: "sliders", perm: "settings:read" },
];
const router = { current: null, view: null, seq: 0 };
const navCounts = {};
const collapsedNavGroups = new Set();
function toggleNavGroup(name) {
  if (collapsedNavGroups.has(name)) collapsedNavGroups.delete(name);
  else collapsedNavGroups.add(name);
  renderNav();
}

function renderNav() {
  const groups = [];
  for (const r of ROUTES) {
    if (!can(r.perm)) continue;
    let g = groups.find((x) => x.name === r.group);
    if (!g) { g = { name: r.group, items: [] }; groups.push(g); }
    g.items.push(r);
  }
  setHtml(document.getElementById("nav"), h`${groups.map((g) => {
    if (router.current && g.items.some((x) => x.id === router.current)) {
      collapsedNavGroups.delete(g.name);
    }
    const isCollapsed = collapsedNavGroups.has(g.name);
    return h`<div class="nav-group">
      <button class="nav-group-btn" type="button" ${act("toggleNavGroup", g.name)} aria-expanded="${String(!isCollapsed)}">
        <span>${g.name}</span>
        ${icon("chevron-down", "icon")}
      </button>
      <div class="nav-group-items"${isCollapsed ? raw(" hidden") : ""}>
        ${g.items.map((r) => h`
          <button class="nav-item" type="button" ${act("navigate", r.id)}${router.current === r.id ? raw(' aria-current="page"') : ""}>
            ${icon(r.icon)}<span class="truncate">${r.title}</span>${navCounts[r.id] ? h`<span class="count" title="Needs attention">${num(navCounts[r.id])}</span>` : ""}
          </button>`)}
      </div>
    </div>`;
  })}`);
}
function setNavCount(id, n) {
  const next = n > 0 ? n : 0;
  if (navCounts[id] === next) return;
  navCounts[id] = next;
  renderNav();
}
function routeFromHash() {
  const id = (location.hash || "").replace(/^#\/?/, "").split("?")[0];
  return ROUTES.find((r) => r.id === id && can(r.perm)) || ROUTES.find((r) => can(r.perm)) || null;
}
function navigate(id) {
  if (location.hash !== "#/" + id) location.hash = "#/" + id;
  else mountRoute();
  closeNav();
}
function mountRoute() {
  const route = routeFromHash();
  const viewEl = document.getElementById("view");
  poller.stop();
  if (router.view && router.view.unmount) router.view.unmount();
  closeOverlay();
  router.seq++;
  if (!route) {
    router.current = null;
    router.view = null;
    setHtml(viewEl, stateEmpty("No sections available", "Your admin role has no read permissions in this console."));
    return;
  }
  router.current = route.id;
  const view = VIEWS[route.id];
  router.view = view;
  document.getElementById("page-title").textContent = route.title;
  document.getElementById("page-eyebrow").textContent = route.group;
  document.title = `${route.title} · ZoAssist Operations`;
  renderNav();
  sync.reset(view.pollMs ? Math.max(view.pollMs * 2.5, 60000) : 30 * 60 * 1000);
  view.mount(viewEl);
  load(view, { silent: false });
  viewEl.focus({ preventScroll: true });
}
/**
 * Runs view.load(): one request cycle at a time; results for a view that is no longer current
 * are discarded by the view via `current(seq)`.
 */
async function load(view, opts) {
  // Background polls never overlap another request cycle; explicit loads may, and any superseded
  // result is discarded by sequence number.
  if (poller.inFlight > 0 && opts && opts.silent) return;
  poller.inFlight++;
  const seq = router.seq;
  try {
    await view.load({ ...opts, seq });
    if (seq === router.seq) { sync.mark(true); poller.failures = 0; }
  } catch (err) {
    if (seq === router.seq) {
      sync.mark(false);
      poller.failures++;
      if (opts && opts.silent) { if (err && err.kind !== "auth") toast(`Refresh failed: ${err.message}`, "bad"); }
      else view.showError && view.showError(err);
      if (!(opts && opts.silent) && !view.showError && err && err.kind !== "auth") toastError(err, "Could not load");
    }
  } finally {
    poller.inFlight--;
    if (seq === router.seq) poller.schedule(view);
  }
}
const current = (seq) => seq === router.seq;
const poller = {
  timer: null,
  inFlight: 0,
  failures: 0,
  stop() { clearTimeout(this.timer); this.timer = null; this.failures = 0; },
  schedule(view) {
    clearTimeout(this.timer);
    if (!view.pollMs) return;
    const delay = view.pollMs * Math.min(8, 2 ** this.failures);
    this.timer = setTimeout(() => {
      if (router.view !== view) return;
      if (document.hidden) { this.schedule(view); return; }
      load(view, { silent: true });
    }, delay);
  },
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !router.view) return;
  health.probe();
  if (router.view.pollMs && sync.isStale()) load(router.view, { silent: true });
});
function refreshView() { if (router.view) load(router.view, { silent: false }); }
/** True when the signed-in role can open the given route. */
function canView(id) { const r = ROUTES.find((x) => x.id === id); return Boolean(r && can(r.perm)); }
/**
 * Opens a view with a filter preset (deep link from a KPI or attention item). Only keys the view
 * already declares in its `state` are applied, and paging restarts at 1.
 */
function goTo(id, patch) {
  const view = VIEWS[id];
  if (!view || !canView(id)) return;
  if (view.state && patch && typeof patch === "object") {
    for (const [k, v] of Object.entries(patch)) if (Object.prototype.hasOwnProperty.call(view.state, k)) view.state[k] = v;
    for (const k of Object.keys(view.state)) if (/^(page|\w+Page)$/.test(k)) view.state[k] = 1;
  }
  navigate(id);
}
/** Options for kpi(): link to a filtered view only when the role can open it. */
function linkTo(id, patch) { return canView(id) ? { action: "goTo", args: [id, patch || {}] } : {}; }

/** Fetch helper for optional sections: returns { ok, data, error } instead of throwing. */
async function attempt(promise) {
  try { return { ok: true, data: await promise }; } catch (error) { return { ok: false, error }; }
}
/** Shows a full-view error in the first container that is still showing a loading skeleton. */
function viewErrorHandler(containerIds) {
  return (err) => {
    for (const id of containerIds) {
      const el = document.getElementById(id);
      if (el && el.querySelector("[aria-busy], .skeleton")) setHtml(el, stateError(err, "refreshView"));
    }
  };
}

// ── 8. Views ────────────────────────────────────────────────────────────────

/* Payment reconciliation flags ------------------------------------------------
 * The server sets isOrphanReconciled + reconciliationNotes when a capture could not be bound
 * cleanly (unknown order, possible double charge, money received for a dead booking). The console
 * only surfaces the server's flag and note; it never decides what the money means. */
const TRIAGE_SCAN_LIMIT = 50;
/** "triage" when the server's note asks for operator action, "info" for a benign auto-recovery, else null. */
function paymentFlag(p) {
  if (!p || p.isOrphanReconciled !== true) return null;
  return /triage|double|refund|mismatch|inactive|expired|cancel/i.test(String(p.reconciliationNotes || "triage")) ? "triage" : "info";
}
function paymentNeedsTriage(p) { return paymentFlag(p) === "triage"; }
function triageBadge(p) {
  const level = paymentFlag(p);
  if (!level) return "";
  return h`<div class="triage"><span class="badge" data-tone="${level === "triage" ? "bad" : "info"}">${level === "triage" ? "Needs triage" : "Auto-reconciled"}</span><div class="cell-sub">${p.reconciliationNotes || "Flagged by the server during reconciliation."}</div></div>`;
}

/* Overview ------------------------------------------------------------------ */
VIEWS.overview = {
  pollMs: 60000,
  mount(el) {
    setHtml(el, h`<div class="view">
      <div class="page-head"><div><p>Server-reported marketplace state. "Today" counts from 00:00 IST. Test bookings are excluded from money figures. Select a figure to open the matching list.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="card">${cardHead("Needs attention", "Work waiting on an operator, most urgent first")}<div id="ov-attention">${stateLoading(3)}</div></div>
      <div id="ov-alerts" class="alerts"></div>
      <div class="kpi-section"><h2>Bookings</h2><div class="kpis" id="ov-bookings">${kpiSkeletons(7)}</div></div>
      <div class="kpi-section"><h2>Money</h2><div class="kpis" id="ov-money">${kpiSkeletons(6)}</div></div>
      <div class="kpi-section"><h2>Supply & coverage</h2><div class="kpis" id="ov-supply">${kpiSkeletons(7)}</div></div>
      <div class="grid-main">
        <div class="card">${cardHead("Booking pipeline", "Current bookings by lifecycle stage")}<div class="card-body" id="ov-pipeline">${stateLoading(3)}</div></div>
        <div class="card">${cardHead("Specialist availability", "Approved partners by live duty state")}<div class="card-body" id="ov-duty">${stateLoading(2)}</div></div>
      </div>
      <div class="card">${cardHead("Cash revenue by service area", "PAID bookings only (amount paid); pass-covered and waived bookings are excluded")}<div class="card-body flush" id="ov-areas">${stateLoading(3)}</div></div>
    </div>`);
  },
  showError: viewErrorHandler(["ov-attention", "ov-bookings", "ov-money", "ov-supply", "ov-pipeline", "ov-duty", "ov-areas"]),
  async load({ seq }) {
    const none = Promise.resolve(null);
    const [ov, fin, safety, failed, pays] = await Promise.all([
      GET("/v1/admin/overview"),
      can("finance:read") ? attempt(GET("/v1/admin/finance/summary")) : none,
      canView("safety") ? attempt(GET("/v1/admin/safety/incidents" + qs({ status: "REPORTED", limit: 1 }))) : none,
      canView("bookings") ? attempt(GET("/v1/admin/bookings" + qs({ status: "ASSIGNMENT_FAILED", limit: 1 }))) : none,
      can("finance:read") ? attempt(GET("/v1/admin/payments" + qs({ limit: TRIAGE_SCAN_LIMIT }))) : none,
    ]);
    if (!current(seq)) return;
    const d = ov.data || {};
    const cats = fin && fin.ok ? (fin.data.data || {}).categories : null;
    setNavCount("bookings", d.unassignedBookingsCount || 0);

    // Every item is computed from a server counter or a server-set flag; nothing is inferred.
    const sf = safety && safety.ok ? safety.data : null;
    const unacked = sf ? Number((sf.pagination || {}).total) || 0 : 0;
    const sfT = (sf && sf.telemetry) || {};
    if (sf) setNavCount("safety", unacked);
    const failedCount = failed && failed.ok ? Number((failed.data.pagination || {}).total) || 0 : 0;
    const flagged = pays && pays.ok ? (pays.data.data || []).filter(paymentNeedsTriage).length : 0;
    const items = [
      { n: unacked, tone: "bad", title: "Safety incidents not acknowledged", hint: `${num(sfT.unacknowledgedP0Count)} P0 · ${num(sfT.escalatedCount)} past the response target`, to: ["safety", { status: "REPORTED" }] },
      { n: d.onlinePartnersCount === 0 && d.activeBookingsCount > 0 ? d.activeBookingsCount : 0, tone: "bad", title: "Active bookings with no specialist online", hint: "Every verified specialist is offline", to: ["partners", { status: "APPROVED", duty: "ALL", search: "" }] },
      { n: failedCount, tone: "bad", title: "Dispatch failed", hint: "No specialist accepted; assign manually or cancel", to: ["bookings", { status: "ASSIGNMENT_FAILED", paymentStatus: "ALL", search: "" }] },
      { n: flagged, tone: "bad", title: "Payments flagged for reconciliation", hint: `Server-flagged captures (latest ${TRIAGE_SCAN_LIMIT} payments checked)`, to: ["finance", { payStatus: "ALL" }] },
      { n: d.unassignedBookingsCount, tone: "warn", title: "Confirmed bookings awaiting dispatch", hint: "Paid or covered, no specialist assigned", to: ["bookings", { status: "CONFIRMED", paymentStatus: "ALL", search: "" }] },
      { n: d.staleOfferCount, tone: "warn", title: "Dispatch offers past their 45 s window", hint: "Not resolved by the offer sweeper", to: ["live", {}] },
      { n: d.openTicketsCount, tone: "warn", title: "Support tickets open or in progress", hint: "Customer issues waiting on triage", to: ["support", { status: "ALL" }] },
      { n: d.pendingRefundsCount, tone: "warn", title: "Refunds in progress", hint: "Requested or processing; not yet returned", to: ["refunds", { refundStatus: "PROCESSING" }] },
      { n: d.pendingKycCount, tone: "info", title: "Partner applications awaiting KYC review", hint: "Submitted, under review or info required", to: ["partners", { status: "ALL", duty: "ALL", search: "" }] },
      { n: d.pendingPaymentBookingsCount, tone: "info", title: "Bookings awaiting customer payment", hint: "Not paid yet; not dispatchable", to: ["bookings", { status: "PENDING_PAYMENT", paymentStatus: "ALL", search: "" }] },
      { n: d.pendingPayoutsCount, tone: "info", title: "Specialist payouts awaiting settlement", hint: `${inr(d.pendingPayoutsPaise)} pending`, to: ["finance", { payoutStatus: "PENDING" }] },
    ].filter((x) => Number(x.n) > 0 && canView(x.to[0]));
    setHtml(document.getElementById("ov-attention"), items.length
      ? h`<ul class="attention">${items.map((x) => h`<li><button type="button" class="attn" data-tone="${x.tone}" ${act("goTo", x.to[0], x.to[1])}>
          <span class="attn-count num">${num(x.n)}</span><span class="attn-text"><span class="strong">${x.title}</span><span class="small muted">${x.hint}</span></span>${icon("chevron-down", "icon icon-sm attn-go")}</button></li>`)}</ul>`
      : h`<div class="state compact">${icon("check")}<h3>Nothing waiting</h3><p>No dispatch, payment, safety, support or KYC work is queued right now.</p></div>`);

    const alerts = [];
    if (d.testBookingsCount > 0) alerts.push(notice("info", `${num(d.testBookingsCount)} test booking(s) worth ${inr(d.testBookingValuePaise)} are excluded from revenue.`, ""));
    setHtml(document.getElementById("ov-alerts"), alerts);

    const bk = (status, extra) => linkTo("bookings", { status, paymentStatus: "ALL", search: "", ...(extra || {}) });
    const activeJobs = (d.assignedBookingsCount || 0) + (d.inProgressBookingsCount || 0);
    setHtml(document.getElementById("ov-bookings"), [
      kpi("Total bookings", num(d.bookingsCount), "All statuses", bk("ALL")),
      kpi("Today", num(d.newTodayBookingsCount), "Created since 00:00 IST"),
      kpi("Pending payment", num(d.pendingPaymentBookingsCount), "Awaiting customer payment", { tone: d.pendingPaymentBookingsCount ? "warn" : "", ...bk("PENDING_PAYMENT") }),
      kpi("Confirmed", num(d.confirmedBookingsCount), `${num(d.unassignedBookingsCount)} awaiting dispatch`, { tone: d.unassignedBookingsCount ? "warn" : "", ...bk("CONFIRMED") }),
      kpi("Active jobs", num(activeJobs), "Assigned, en route, arrived or in progress", linkTo("live")),
      kpi("Completed", num(d.completedBookingsCount), "Finished jobs", { tone: "ok", ...bk("COMPLETED") }),
      kpi("Cancelled", num(d.cancelledBookingsCount), "All time", bk("CANCELLED")),
    ]);
    setHtml(document.getElementById("ov-money"), [
      kpi("Gross booking value", inr(d.grossBookingValuePaise), "Booked value past the payment step", linkTo("finance")),
      kpi("Cash collected", inr(d.totalRevenuePaise), "PAID bookings, amount paid", { tone: "ok", ...bk("ALL", { paymentStatus: "PAID" }) }),
      kpi("Refunded", inr(d.totalRefundedPaise), `${num(d.refundsCount)} refund(s) completed`, linkTo("refunds", { refundStatus: "COMPLETED" })),
      kpi("Outstanding payment", cats ? inr(cats.pendingPayment.paise) : num(d.pendingPaymentsCount), cats ? `${num(cats.pendingPayment.count)} booking(s) with payment pending` : "Bookings with payment pending", { tone: "warn", ...bk("ALL", { paymentStatus: "PENDING" }) }),
      kpi("Pass redemptions", inr(d.passRedemptionValuePaise), "Prepaid pass value used", bk("ALL", { paymentStatus: "PASS_COVERED" })),
      kpi("Pending payouts", inr(d.pendingPayoutsPaise), `${num(d.pendingPayoutsCount)} payout(s) awaiting settlement`, linkTo("finance", { payoutStatus: "PENDING" })),
    ]);
    const pt = (patch) => linkTo("partners", { status: "ALL", duty: "ALL", search: "", ...patch });
    setHtml(document.getElementById("ov-supply"), [
      kpi("Partners", num(d.totalPartnersCount), "All registration states", pt({})),
      kpi("Verified", num(d.partnersCount), "KYC approved", pt({ status: "APPROVED" })),
      kpi("Online now", num(d.onlinePartnersCount), "Verified and online"),
      kpi("Available", num(d.availablePartnersCount), "Online without an active job", { tone: "ok", ...pt({ duty: "AVAILABLE" }) }),
      kpi("Pending KYC", num(d.pendingKycCount), "Submitted or under review", { tone: d.pendingKycCount ? "warn" : "", ...pt({}) }),
      kpi("Service areas", num(d.areasCount), "Configured cities and areas", linkTo("areas")),
      kpi("Live services", `${num(d.activeServicesCount)} / ${num(d.servicesCount)}`, "Bookable / catalogued", { small: true, ...linkTo("catalogue") }),
    ]);
    setHtml(document.getElementById("ov-pipeline"), bars([
      { label: "Pending payment", value: d.pendingPaymentBookingsCount, tone: "warn" },
      { label: "Awaiting dispatch", value: d.unassignedBookingsCount, tone: "warn" },
      { label: "Assigned", value: d.assignedBookingsCount, tone: "violet" },
      { label: "En route / on site", value: d.inProgressBookingsCount, tone: "info" },
      { label: "Completed", value: d.completedBookingsCount, tone: "ok" },
      { label: "Cancelled", value: d.cancelledBookingsCount, tone: "neutral" },
    ]));
    setHtml(document.getElementById("ov-duty"), h`${bars([
      { label: "Available", value: d.availablePartnersCount, tone: "ok" },
      { label: "Busy", value: d.busyPartnersCount, tone: "info" },
      { label: "Offline", value: d.offlinePartnersCount, tone: "neutral" },
    ])}<p class="small muted">Open support tickets: <strong>${num(d.openTicketsCount)}</strong></p>`);
    setHtml(document.getElementById("ov-areas"), table([
      { label: "Service area", render: (a) => cell(a.serviceAreaId, "", true) },
      { label: "Paid bookings", align: "right", render: (a) => h`<span class="num">${num(a.bookingsCount)}</span>` },
      { label: "Cash revenue", align: "right", render: (a) => h`<span class="num strong">${inr(a.totalRevenuePaise)}</span>` },
    ], d.serviceAreaBreakdown || [], { empty: stateEmpty("No paid bookings yet", "Revenue appears here once bookings are paid.") }));
  },
};

/* Analytics & Business KPIs (Domain 5.9 / Part 26) ---------------------------- */
VIEWS.analytics = {
  pollMs: 60000,
  timeframe: "all",
  serviceAreaId: "",
  mount(el) {
    const tf = this.timeframe || "all";
    setHtml(el, h`<div class="view">
      <div class="page-head">
        <div>
          <p>Domain 5.9 Authoritative Product Analytics & Operational Metrics Engine. Verified against Master Specification Part 26.</p>
        </div>
        <div class="page-actions">
          <label for="an-timeframe" class="xs strong muted">Timeframe:</label>
          <select class="input input-sm" id="an-timeframe" data-change-action="setAnalyticsTimeframe">
            <option value="day" ${tf === "day" ? "selected" : ""}>Today (00:00 IST)</option>
            <option value="week" ${tf === "week" ? "selected" : ""}>This Week</option>
            <option value="month" ${tf === "month" ? "selected" : ""}>This Month</option>
            <option value="all" ${tf === "all" ? "selected" : ""}>All Time</option>
          </select>
          <span class="sync-note" data-sync-note>Loading…</span>
        </div>
      </div>

      <div class="kpi-section">
        <h2>Commercial Performance & Revenue Metrics</h2>
        <div class="kpis" id="an-revenue">${kpiSkeletons(4)}</div>
      </div>

      <div class="kpi-section">
        <h2>Operational Efficiency & Supply Metrics</h2>
        <div class="kpis" id="an-operations">${kpiSkeletons(4)}</div>
      </div>

      <div class="grid-main">
        <div class="card">
          ${cardHead("Fulfillment & Pipeline Ratios", "Dispatch, cancellation, and dispute percentage breakdown")}
          <div class="card-body" id="an-ratios">${stateLoading(3)}</div>
        </div>
        <div class="card">
          ${cardHead("Supply & Utilization Audit", "Active specialist service hours vs total online shift capacity")}
          <div class="card-body" id="an-utilization">${stateLoading(3)}</div>
        </div>
      </div>

      <div class="card">
        ${cardHead("Authoritative Metrics Audit Register", "Raw inputs, commission calculations, and transparent mathematical values")}
        <div class="card-body flush" id="an-audit-table">${stateLoading(4)}</div>
      </div>
    </div>`);
  },
  showError: viewErrorHandler(["an-revenue", "an-operations", "an-ratios", "an-utilization", "an-audit-table"]),
  async load({ seq }) {
    const tf = this.timeframe || "all";
    const area = this.serviceAreaId || "";
    const url = `/v1/admin/analytics/metrics?timeframe=${encodeURIComponent(tf)}${area ? `&serviceAreaId=${encodeURIComponent(area)}` : ""}`;
    const res = await GET(url);
    if (!current(seq)) return;
    const d = res.data || {};

    setHtml(document.getElementById("an-revenue"), [
      kpi("Gross Merchandise Value (GMV)", inr(d.gmvPaise || 0), "SUM(totalPaise WHERE status='COMPLETED')", { tone: "ok" }),
      kpi("Net Platform Revenue", inr(d.netPlatformRevenuePaise || 0), "20% commission - platform discounts", { tone: "ok" }),
      kpi("Platform Take Rate", `${d.platformTakeRatePercentage || 0}%`, "(Net Platform Revenue / GMV) * 100", { tone: "ok" }),
      kpi("Platform Discounts", inr(d.totalDiscountPaise || 0), "Promotional deductions funded by platform", { tone: d.totalDiscountPaise ? "warn" : "" }),
    ]);

    setHtml(document.getElementById("an-operations"), [
      kpi("Partner Utilization", `${d.partnerUtilizationRatePercentage || 0}%`, "(Active Service Hours / Online Shift Hours) * 100", { tone: "ok" }),
      kpi("Dispatch Fulfillment", `${d.dispatchFulfillmentRatePercentage || 0}%`, "(Completed / Total Confirmed Requests) * 100", { tone: "ok" }),
      kpi("Cancellation Rate", `${d.cancellationRatePercentage || 0}%`, "(Cancelled / Total Confirmed Bookings) * 100", { tone: d.cancellationRatePercentage > 10 ? "warn" : "" }),
      kpi("Dispute Rate", `${d.disputeRatePercentage || 0}%`, "(Disputed Bookings / Completed Bookings) * 100", { tone: d.disputeRatePercentage > 5 ? "bad" : "" }),
    ]);

    setHtml(document.getElementById("an-ratios"), bars([
      { label: "Dispatch Fulfillment Rate", value: d.dispatchFulfillmentRatePercentage || 0, tone: "ok" },
      { label: "Cancellation Rate", value: d.cancellationRatePercentage || 0, tone: "warn" },
      { label: "Dispute Rate", value: d.disputeRatePercentage || 0, tone: "bad" },
    ]));

    setHtml(document.getElementById("an-utilization"), h`
      ${bars([
        { label: "Partner Utilization Rate", value: d.partnerUtilizationRatePercentage || 0, tone: "violet" },
      ])}
      <p class="small muted">
        Active Service Duration: <strong>${d.activeServiceHours || 0} hrs</strong> ·
        Online Shift Capacity: <strong>${d.onlineShiftHours || 0} hrs</strong>
      </p>
    `);

    const auditRows = [
      { metric: "Gross Merchandise Value (GMV)", formula: "SUM(Booking.totalPaise WHERE status = 'COMPLETED')", value: inr(d.gmvPaise || 0) },
      { metric: "Total Platform Commission (20%)", formula: "Math.round(GMV * 0.20)", value: inr(d.totalPlatformCommissionPaise || 0) },
      { metric: "Platform Discounts Deducted", formula: "SUM(Booking.discountPaise WHERE status = 'COMPLETED')", value: inr(d.totalDiscountPaise || 0) },
      { metric: "Net Platform Revenue", formula: "Total Commission - Platform Discounts", value: inr(d.netPlatformRevenuePaise || 0) },
      { metric: "Platform Take Rate", formula: "(Net Platform Revenue / GMV) * 100", value: `${d.platformTakeRatePercentage || 0}%` },
      { metric: "Completed Bookings", formula: "COUNT(Booking WHERE status = 'COMPLETED')", value: num(d.completedBookings || 0) },
      { metric: "Total Confirmed Requests", formula: "COUNT(Booking WHERE status IN confirmedStatuses)", value: num(d.totalConfirmedBookings || 0) },
      { metric: "Cancelled Bookings", formula: "COUNT(Booking WHERE status IN ['CANCELLED', 'REFUNDED'])", value: num(d.cancelledBookings || 0) },
      { metric: "Disputed Bookings", formula: "COUNT(Tickets/Reviews on completed bookings)", value: num(d.disputedBookings || 0) },
      { metric: "Active Service Hours", formula: "SUM(completedAt - startedAt)", value: `${d.activeServiceHours || 0} hrs` },
      { metric: "Online Shift Capacity", formula: "Active approved specialists * shift hours", value: `${d.onlineShiftHours || 0} hrs` },
    ];

    setHtml(document.getElementById("an-audit-table"), table([
      { label: "Authoritative Metric", render: (r) => cell(r.metric, "", true) },
      { label: "Mathematical Definition / Formula", render: (r) => h`<code class="small muted">${r.formula}</code>` },
      { label: "Computed Result", align: "right", render: (r) => h`<span class="num strong">${r.value}</span>` },
    ], auditRows));
  },
};

/* Bookings & dispatch -------------------------------------------------------- */
const BOOKING_STATUS_OPTIONS = [["ALL", "All statuses"], ["PENDING_PAYMENT", "Pending payment"], ["CONFIRMED", "Confirmed"], ["PARTNER_ASSIGNED", "Assigned"], ["PARTNER_EN_ROUTE", "En route"], ["PARTNER_ARRIVED", "Arrived"], ["IN_PROGRESS", "In progress"], ["COMPLETED", "Completed"], ["CANCELLED", "Cancelled"], ["ASSIGNMENT_FAILED", "Dispatch failed"], ["REFUND_PENDING", "Refund pending"], ["REFUNDED", "Refunded"]];
/** Statuses in which a booking without a specialist is waiting on dispatch. */
const DISPATCHABLE = new Set(["CONFIRMED", "ASSIGNMENT_FAILED"]);
function bookingFiltersActive(s) { return s.status !== "ALL" || s.paymentStatus !== "ALL" || Boolean(s.search); }
/** Plain-language meaning of each booking paymentStatus, for the booking drawer. */
const PAYMENT_MEANING = {
  PAID: "Paid online. The gateway captured the amount shown as paid.",
  PENDING: "Not paid yet. The customer has not completed checkout.",
  PASS_COVERED: "Covered by a prepaid visit pass. No gateway payment was taken.",
  WAIVED: "Waived. No money was collected and it is never counted as revenue.",
  REFUNDED: "Refunded to the customer.",
  FAILED: "The payment attempt failed. No money was captured.",
};
const PAYMENT_STATUS_OPTIONS = [["ALL", "All payments"], ["PAID", "Paid"], ["PENDING", "Pending"], ["PASS_COVERED", "Pass covered"], ["WAIVED", "Waived"], ["REFUNDED", "Refunded"], ["FAILED", "Failed"]];

VIEWS.bookings = {
  pollMs: 30000,
  state: { status: "ALL", paymentStatus: "ALL", search: "", page: 1, limit: 25, sortBy: "createdAt", sortOrder: "desc" },
  mount(el) {
    const s = this.state;
    setHtml(el, h`<div class="view">
      <div class="page-head"><div><p>Search, filter and act on bookings. Actions are limited to what the server allows for each booking's current state.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="kpis" id="bk-dispatch">${kpiSkeletons(3)}</div>
      <div class="card">
        <div class="toolbar">${searchBox("bookingSearch", s.search, "Search booking ID, customer, phone, building or specialist")}
          ${selectEl("bookingStatus", s.status, BOOKING_STATUS_OPTIONS, "Booking status")}
          ${selectEl("bookingPayment", s.paymentStatus, PAYMENT_STATUS_OPTIONS, "Payment status")}
          ${bookingFiltersActive(s) ? btn("Clear filters", "bookingClear", [], { size: "sm", icon: "x" }) : ""}</div>
        <div id="bk-table">${stateLoading(6)}</div>
      </div>
    </div>`);
  },
  showError: viewErrorHandler(["bk-table", "bk-dispatch"]),
  async load({ seq }) {
    const s = this.state;
    const [list, dispatch] = await Promise.all([
      GET("/v1/admin/bookings" + qs({ status: s.status, paymentStatus: s.paymentStatus, search: s.search, page: s.page, limit: s.limit, sortBy: s.sortBy, sortOrder: s.sortOrder })),
      attempt(GET("/v1/admin/dispatch/overview")),
    ]);
    if (!current(seq)) return;
    if (dispatch.ok) {
      const dd = dispatch.data.data || {};
      const capped = (arr, cap) => `${num(arr.length)}${arr.length >= cap ? "+" : ""}`;
      const unassigned = dd.unassignedBookings || [];
      setNavCount("bookings", unassigned.length);
      setHtml(document.getElementById("bk-dispatch"), [
        kpi("Awaiting dispatch", capped(unassigned, 25), "Confirmed with no specialist", { tone: unassigned.length ? "warn" : "", action: "bookingStatus", args: ["CONFIRMED"] }),
        kpi("Offers in flight", capped(dd.pendingOffers || [], 20), "Waiting on worker acceptance", { action: "navigate", args: ["live"] }),
        kpi("Active jobs", capped(dd.activeJobs || [], 25), "Assigned through in progress", { action: "navigate", args: ["live"] }),
      ]);
    } else {
      setHtml(document.getElementById("bk-dispatch"), notice("warn", "Dispatch telemetry unavailable.", dispatch.error.message));
    }
    const rows = list.data || [];
    const sort = { key: s.sortBy, dir: s.sortOrder, action: "bookingSort" };
    setHtml(document.getElementById("bk-table"), h`${table([
      { label: "Booking", sort: "createdAt", render: (b) => cell(b.bookingId, `Created ${fmtDateTime(b.createdAt)}`, true) },
      { label: "Customer", render: (b) => cell(b.address?.contactName || DASH, b.address?.contactPhone || b.customerUid) },
      { label: "Service", render: (b) => h`<span class="small">${itemsSummary(b.items)}</span>` },
      { label: "Schedule", sort: "scheduledDate", render: (b) => cell(b.scheduledDate || DASH, b.scheduledWindowStart ? `${b.scheduledWindowStart}–${b.scheduledWindowEnd || ""}` : "") },
      { label: "Locality", render: (b) => { const l = localityOf(b.address); return cell(l.main, l.sub); } },
      { label: "Specialist", render: (b) => b.assignedPartner?.partnerUid ? cell(b.assignedPartner.name || b.assignedPartner.partnerUid, b.assignedPartner.phone || "") : (DISPATCHABLE.has(b.status) ? h`<span class="badge" data-tone="${b.status === "ASSIGNMENT_FAILED" ? "bad" : "warn"}">Unassigned</span>` : h`<span class="small muted">${DASH}</span>`) },
      { label: "Status", sort: "status", render: (b) => badge(b.status, "booking") },
      { label: "Payment", sort: "paymentStatus", render: (b) => badge(b.paymentStatus, "bookingPayment") },
      { label: "Amount", sort: "totalPaise", align: "right", render: (b) => h`<span class="num strong">${inr(b.totalPaise)}</span>` },
      { label: "Updated", sort: "updatedAt", render: (b) => h`<span class="small muted nowrap" title="${fmtDateTime(b.updatedAt)} IST">${relTime(b.updatedAt)}</span>` },
    ], rows, { sort, rowAction: "openBooking", rowArg: (b) => b.bookingId, empty: bookingFiltersActive(s)
      ? h`<div class="state">${icon("inbox")}<h3>No bookings match these filters</h3><p>${[s.status !== "ALL" ? label(s.status) : "", s.paymentStatus !== "ALL" ? `payment ${label(s.paymentStatus).toLowerCase()}` : "", s.search ? `“${s.search}”` : ""].filter(Boolean).join(" · ")}</p>${btn("Clear filters", "bookingClear", [], { size: "sm" })}</div>`
      : stateEmpty("No bookings yet", "Bookings appear here once customers check out.") })}${pager(list.pagination, "bookingPage")}`);
  },
};

async function openBooking(bookingId) {
  const token = openDrawer(`Booking ${bookingId}`, "Loading…");
  try {
    const res = await GET(`/v1/admin/bookings/${enc(bookingId)}`);
    const { booking: b = {}, assignment, payment, supportTickets = [], auditLogs = [], allowedActions = {} } = res.data || {};
    const ap = b.assignedPartner && b.assignedPartner.partnerUid ? b.assignedPartner : null;
    const loc = b.partnerLocation && isNum(b.partnerLocation.latitude) ? b.partnerLocation : null;
    const history = (assignment && assignment.statusHistory) || [];
    const body = h`
      <div class="page-actions">${badge(b.status, "booking")} ${badge(b.paymentStatus, "bookingPayment", b.paymentStatus === "WAIVED" ? "Waived (not paid)" : undefined)} ${b.isTestBooking ? h`<span class="badge" data-tone="violet">Test booking</span>` : ""}</div>
      ${b.paymentStatus ? notice(b.paymentStatus === "PAID" || b.paymentStatus === "PASS_COVERED" ? "info" : b.paymentStatus === "FAILED" ? "bad" : "warn", `Payment: ${label(b.paymentStatus)}.`, PAYMENT_MEANING[b.paymentStatus] || "") : ""}
      ${section("Amounts", h`<div class="lines">
        <div class="line"><span>Subtotal</span><span class="num">${inr(b.subtotalPaise)}</span></div>
        ${b.discountPaise ? h`<div class="line"><span>Discount${b.couponCode ? ` (${b.couponCode})` : ""}</span><span class="num">−${inr(b.discountPaise)}</span></div>` : ""}
        <div class="line"><span>Service fee</span><span class="num">${inr(b.serviceFeePaise)}</span></div>
        <div class="line total"><span>Total</span><span class="num">${inr(b.totalPaise)}</span></div>
        <div class="line"><span>Amount paid</span><span class="num">${inr(b.amountPaidPaise)}</span></div>
        ${b.passAmountRedeemedPaise ? h`<div class="line"><span>Pass redeemed</span><span class="num">${inr(b.passAmountRedeemedPaise)}</span></div>` : ""}
        ${b.waivedAmountPaise ? h`<div class="line"><span>Waived</span><span class="num">${inr(b.waivedAmountPaise)}</span></div>` : ""}</div>`)}
      ${section("Customer & doorstep", kv([
        ["Customer", b.address?.contactName || b.customerUid],
        ["Phone", b.address?.contactPhone],
        ["Customer ID", b.customerUid ? h`<span class="mono">${b.customerUid}</span> ${canView("customers") ? h`<button type="button" class="link-btn" ${act("openCustomer", b.customerUid)}>Open customer</button>` : ""}` : null],
        ["Address", addressLine(b.address)],
        ["Instructions", b.address?.serviceInstructions || b.address?.gateInstructions],
        ["Schedule", `${b.scheduledDate || DASH}${b.scheduledWindowStart ? ` · ${b.scheduledWindowStart}–${b.scheduledWindowEnd || ""}` : ""}`],
        ["Service area", b.serviceAreaId],
      ]))}
      ${section("Services", h`<div class="lines">${(b.items || []).map((i) => h`<div class="line"><span>${i.serviceName || i.serviceId}${i.taskOptionName ? h` <span class="muted">· ${i.taskOptionName}</span>` : ""} ×${i.qty || 1}</span><span class="num">${inr(i.totalPaise)}</span></div>`)}${(b.extensions || []).map((x) => h`<div class="line"><span>Extension +${x.durationMinutes} min <span class="muted">(${label(x.status)}, ${label(x.paymentStatus)})</span></span><span class="num">${inr(x.totalAdditionalPaise)}</span></div>`)}</div>`)}
      ${section("Specialist", ap ? kv([
        ["Name", ap.name], ["Phone", ap.phone], ["Partner ID", h`<span class="mono">${ap.partnerUid}</span> ${canView("partners") ? h`<button type="button" class="link-btn" ${act("openPartner", ap.partnerUid)}>Open partner</button>` : ""}`],
        ["Rating", isNum(res.data.partnerRating) ? `${Number(res.data.partnerRating).toFixed(1)} / 5 from ${num(res.data.partnerReviewCount)} review(s)` : "No ratings yet"],
        ["Live location", loc ? h`${Number(loc.latitude).toFixed(5)}, ${Number(loc.longitude).toFixed(5)} <span class="muted">· ${loc.updatedAt ? `updated ${relTime(loc.updatedAt)}` : "time unknown"}</span>` : "Not shared"],
        ["ETA", isNum(b.estimatedArrivalMinutes) ? `${b.estimatedArrivalMinutes} min (server estimate)` : null],
        ["Started", b.startedAt ? fmtDateTime(b.startedAt) : null], ["Completed", b.completedAt ? fmtDateTime(b.completedAt) : null],
      ]) : h`<p class="muted">No specialist assigned.</p>`)}
      ${section("Dispatch history", history.length ? h`<ol class="timeline">${history.slice().reverse().map((e) => h`<li><div><div class="strong">${label(e.status)}</div><div class="small muted">${fmtDateTime(e.changedAt)} · ${e.changedBy || "system"}</div>${e.note ? h`<div class="small">${e.note}</div>` : ""}</div></li>`)}</ol>` : h`<p class="muted">No assignment recorded.</p>`)}
      ${section("Payment record", payment ? kv([
        ["Gateway status", badge(payment.status, "payment")], ["Refund", badge(payment.refundStatus || "NONE", "refund")],
        ["Amount", inr(payment.amountPaise)], ["Order ID", h`<span class="mono">${payment.providerOrderId}</span>`],
        ["Payment ID", h`<span class="mono">${payment.providerPaymentId || payment.gatewayPaymentId}</span>`],
        payment.refundId ? ["Refund ID", h`<span class="mono">${payment.refundId}</span>`] : null,
        payment.refundAmountPaise ? ["Refund amount", inr(payment.refundAmountPaise)] : null,
        payment.refundReason ? ["Refund reason", payment.refundReason] : null,
        payment.refundedAt ? ["Refunded at", fmtDateTime(payment.refundedAt)] : null,
      ]) : h`<p class="muted">No gateway payment record for this booking${b.paymentStatus === "PASS_COVERED" ? " (covered by a pass)" : b.paymentStatus === "WAIVED" ? " (waived)" : ""}.</p>`)}
      ${supportTickets.length ? section("Support tickets", h`<div class="lines">${supportTickets.map((t) => h`<div class="line"><span><span class="mono">${t.ticketId}</span> ${t.subject}</span>${badge(t.status, "ticket")}</div>`)}</div>`) : ""}
      ${section("Audit trail", auditLogs.length ? h`<ol class="timeline">${auditLogs.map((l) => h`<li><div><div class="strong">${label(l.action)}</div><div class="small muted">${fmtDateTime(l.createdAt)} · ${l.adminEmail || l.adminUid}</div></div></li>`)}</ol>` : h`<p class="muted">No admin actions recorded.</p>`)}`;
    const id = b.bookingId;
    const transitions = allowedActions.statusTransitions || [];
    const any = allowedActions.canAutoAssign || allowedActions.canAssign || allowedActions.canRelease || transitions.length || allowedActions.canRefund;
    const foot = any ? h`
      ${allowedActions.canAutoAssign ? btn("Auto-dispatch", "bookingAutoAssign", [id], { tone: "primary", perm: "dispatch:write" }) : ""}
      ${allowedActions.canAssign ? btn("Assign specialist", "bookingAssign", [id], { perm: "dispatch:write" }) : ""}
      ${allowedActions.canRelease ? btn("Release specialist", "bookingRelease", [id], { perm: "dispatch:write" }) : ""}
      ${transitions.length ? btn("Change status", "bookingStatusDialog", [id, b.status, transitions], { perm: "dispatch:write" }) : ""}
      <span class="spacer"></span>
      ${allowedActions.canRefund ? btn("Refund payment", "bookingRefund", [id, payment ? payment.amountPaise : null], { tone: "danger", perm: "finance:refund" }) : ""}` : h`<span class="small muted">No admin actions are available for a ${label(b.status).toLowerCase()} booking.</span>`;
    updateDrawer(token, body, foot, `Created ${fmtDateTime(b.createdAt)} IST · updated ${relTime(b.updatedAt)}`);
  } catch (err) {
    updateDrawer(token, stateError(err), null, "");
  }
}
function afterBookingMutation(bookingId) {
  if (router.view === VIEWS.bookings || router.view === VIEWS.live) load(router.view, { silent: true });
  if (document.querySelector("#overlay-root .drawer")) openBooking(bookingId);
}
function bookingAutoAssign(bookingId) {
  confirmAction({
    title: "Auto-dispatch booking",
    message: `Search for the nearest eligible verified specialist for ${bookingId} using the server's concentric dispatch (3 km, 7 km, 15 km).`,
    confirmLabel: "Dispatch",
    onConfirm: async () => {
      const r = await POST(`/v1/admin/bookings/${enc(bookingId)}/auto-assign`);
      const p = (r.data && r.data.assignedPartner) || {};
      toast(`Dispatched ${bookingId} to ${p.name || p.partnerUid || "a specialist"}.`);
      afterBookingMutation(bookingId);
    },
  });
}
async function bookingAssign(bookingId) {
  let partners = [];
  try {
    partners = (await GET("/v1/admin/partners" + qs({ status: "APPROVED", limit: 100 }))).data || [];
  } catch (err) { toastError(err, "Could not load specialists"); return; }
  const eligible = partners.filter((p) => p.eligibility && p.eligibility.isEligible);
  const others = partners.length - eligible.length;
  openDialog({
    title: `Assign a specialist to ${bookingId}`,
    submitLabel: "Assign",
    body: eligible.length
      ? h`${field("Specialist", selectField("partnerUid", "", [["", "Select a specialist"], ...eligible.map((p) => [p.uid, `${p.fullName} · ${label(p.primaryService)} · ${isNum(p.rating) ? Number(p.rating).toFixed(1) + "★" : "no ratings"}`])]), "Only approved, online specialists without an active job are listed.")}
         ${others ? h`<p class="small muted">${num(others)} approved specialist(s) are not eligible right now (offline or on another job).</p>` : ""}`
      : notice("warn", "No eligible specialists.", "Every approved specialist is offline or already on a job."),
    onSubmit: async (v) => {
      if (!v.partnerUid) throw invalid("Select a specialist.");
      await POST(`/v1/admin/bookings/${enc(bookingId)}/assign`, { partnerUid: v.partnerUid });
      toast(`Assigned ${bookingId}.`);
      afterBookingMutation(bookingId);
    },
  });
}
function bookingRelease(bookingId) {
  confirmAction({
    title: "Release specialist",
    message: `Return ${bookingId} to the dispatch queue and free the assigned specialist.`,
    confirmLabel: "Release",
    reason: { label: "Reason", placeholder: "e.g. Specialist unavailable", required: true },
    onConfirm: async (v) => {
      await POST(`/v1/admin/bookings/${enc(bookingId)}/unassign`, { reason: v.reason });
      toast(`Released the specialist from ${bookingId}.`);
      afterBookingMutation(bookingId);
    },
  });
}
function bookingStatusDialog(bookingId, fromStatus, transitions) {
  const needsNote = fromStatus === "PARTNER_ARRIVED" || fromStatus === "IN_PROGRESS";
  openDialog({
    title: `Change status of ${bookingId}`,
    submitLabel: "Apply",
    body: h`<p class="small muted">Current status: ${badge(fromStatus, "booking")}. Start and completion are recorded by the worker's OTP flow and cannot be set here.</p>
      ${field("New status", selectField("status", transitions[0], transitions.map((t) => [t, label(t)])))}
      ${field(needsNote ? "Reason (required to cancel)" : "Note", h`<textarea class="textarea" name="note" maxlength="500"></textarea>`)}`,
    onSubmit: async (v) => {
      if (v.status === "CANCELLED" && needsNote && !v.note) throw invalid("A reason is required to cancel work already under way.");
      await POST(`/v1/admin/bookings/${enc(bookingId)}/status`, { status: v.status, note: v.note });
      toast(`${bookingId} is now ${label(v.status)}.`);
      afterBookingMutation(bookingId);
    },
  });
}
function bookingRefund(bookingId, amountPaise) {
  confirmAction({
    title: "Refund payment",
    message: `Refund ${inr(amountPaise)} for ${bookingId}. In test mode the refund is simulated; with a live gateway it stays "processing" until the gateway confirms it.`,
    confirmLabel: "Refund",
    tone: "danger",
    reason: { label: "Refund reason", placeholder: "e.g. Service not delivered", required: true },
    onConfirm: async (v) => {
      const r = await POST(`/v1/admin/payments/${enc(bookingId)}/refund`, { reason: v.reason });
      const d = r.data || {};
      const done = d.refundStatus === "COMPLETED";
      toast(done ? `Refund ${d.simulated ? "simulated (test mode)" : "completed"} for ${bookingId} · ${d.refundId}.` : `Refund submitted for ${bookingId}; awaiting gateway confirmation.`, done ? "ok" : "info");
      afterBookingMutation(bookingId);
      if (router.view === VIEWS.finance || router.view === VIEWS.refunds) load(router.view, { silent: true });
    },
  });
}

/* Live operations ----------------------------------------------------------- */
VIEWS.live = {
  pollMs: 15000,
  ticker: null,
  mount(el) {
    setHtml(el, h`<div class="view">
      <div class="page-head"><div><p>Active work from the dispatch engine, refreshed every 15 s while this tab is visible. Locations appear only when the worker app has shared a timestamped position.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="kpis" id="lv-kpis">${kpiSkeletons(6)}</div>
      <div class="board" id="lv-board">${stateLoading(4)}</div>
      <div class="card">${cardHead("Recently rejected or expired offers", "Last 10 offers workers declined or let lapse")}<div class="card-body flush" id="lv-rejections">${stateLoading(2)}</div></div>
    </div>`);
    clearInterval(this.ticker);
    this.ticker = setInterval(() => {
      if (document.hidden) return;
      document.querySelectorAll("[data-expires]").forEach((n) => {
        const left = Math.max(0, Math.round((Number(n.getAttribute("data-expires")) - Date.now()) / 1000));
        n.textContent = left > 0 ? `${left}s left` : "Window passed";
      });
    }, 1000);
  },
  unmount() { clearInterval(this.ticker); this.ticker = null; },
  showError: viewErrorHandler(["lv-kpis", "lv-board", "lv-rejections"]),
  async load({ seq }) {
    const [res, ov] = await Promise.all([GET("/v1/admin/dispatch/overview"), can("overview:read") ? attempt(GET("/v1/admin/overview")) : Promise.resolve(null)]);
    if (!current(seq)) return;
    const fetchedAt = Date.now();
    const d = res.data || {};
    // The dispatch engine marks a booking PARTNER_ASSIGNED when the offer is sent; until the worker
    // accepts, it belongs in "Offers out" only.
    const offered = new Set((d.pendingOffers || []).map((o) => o.bookingId));
    const active = (d.activeJobs || []).filter((b) => !(b.status === "PARTNER_ASSIGNED" && offered.has(b.bookingId)));
    const by = (st) => active.filter((b) => b.status === st);
    const o = ov && ov.ok ? ov.data.data || {} : null;
    setHtml(document.getElementById("lv-kpis"), [
      kpi("Pending dispatch", num((d.unassignedBookings || []).length), "Confirmed, no specialist", { tone: (d.unassignedBookings || []).length ? "warn" : "" }),
      kpi("Offers out", num((d.pendingOffers || []).length), "45 s acceptance windows"),
      kpi("Assigned", num(by("PARTNER_ASSIGNED").length), "Accepted, not yet travelling"),
      kpi("En route / arrived", num(by("PARTNER_EN_ROUTE").length + by("PARTNER_ARRIVED").length), "Travelling or at the door"),
      kpi("In progress", num(by("IN_PROGRESS").length), "Start OTP verified", { tone: "brand" }),
      o ? kpi("Completed", num(o.completedBookingsCount), `${num(o.staleOfferCount)} stale offer(s)`, { tone: o.staleOfferCount ? "bad" : "ok" }) : kpi("Completed", DASH, "Requires overview access"),
    ]);
    const jobCard = (b, extra) => {
      const loc = b.partnerLocation && isNum(b.partnerLocation.latitude) ? b.partnerLocation : null;
      return h`<button class="job" type="button" ${act("openBooking", b.bookingId)}>
        <span class="top"><span class="mono strong">${b.bookingId}</span>${extra || badge(b.paymentStatus, "bookingPayment")}</span>
        <span class="small">${itemsSummary(b.items)}</span>
        <span class="small muted">${localityOf(b.address).main} · ${b.scheduledDate || ""} ${b.scheduledWindowStart || ""}</span>
        ${b.assignedPartner && b.assignedPartner.partnerUid ? h`<span class="small">${icon("briefcase", "icon icon-sm")} ${b.assignedPartner.name || b.assignedPartner.partnerUid}</span>` : ""}
        ${b.status && b.status !== "CONFIRMED" ? h`<span class="xs ${loc ? "" : "muted"}">${loc ? `GPS ${Number(loc.latitude).toFixed(4)}, ${Number(loc.longitude).toFixed(4)} · ${loc.updatedAt ? relTime(loc.updatedAt) : "time unknown"}` : "No live location shared"}</span>` : ""}
      </button>`;
    };
    const offerCard = (x) => h`<button class="job" type="button" ${act("openBooking", x.bookingId)}>
        <span class="top"><span class="mono strong">${x.bookingId}</span><span class="badge" data-tone="warn" data-expires="${fetchedAt + (Number(x.secondsRemaining) || 0) * 1000}">${num(x.secondsRemaining)}s left</span></span>
        <span class="small">${icon("briefcase", "icon icon-sm")} ${x.partnerName} ${x.partnerPhone ? h`<span class="muted">· ${x.partnerPhone}</span>` : ""}</span>
        <span class="xs muted">${isNum(x.partnerRating) ? `${Number(x.partnerRating).toFixed(1)}★ from ${num(x.partnerRatingCount)} review(s)` : "No ratings yet"}</span></button>`;
    const lane = (title, items, render, emptyText) => h`<section class="lane"><div class="lane-head"><h3>${title} <span class="badge plain">${num(items.length)}</span></h3></div>
      <div class="lane-body">${items.length ? items.map(render) : h`<div class="state compact"><p>${emptyText}</p></div>`}</div></section>`;
    setHtml(document.getElementById("lv-board"), [
      lane("Pending dispatch", d.unassignedBookings || [], (b) => jobCard(b, badge("CONFIRMED", "booking", "Unassigned")), "Nothing waiting for a specialist."),
      lane("Offers out", d.pendingOffers || [], offerCard, "No offers awaiting acceptance."),
      lane("Assigned", by("PARTNER_ASSIGNED"), (b) => jobCard(b), "No accepted jobs waiting to travel."),
      lane("En route", by("PARTNER_EN_ROUTE"), (b) => jobCard(b), "No specialists travelling."),
      lane("Arrived", by("PARTNER_ARRIVED"), (b) => jobCard(b), "No specialists at a doorstep."),
      lane("In progress", by("IN_PROGRESS"), (b) => jobCard(b), "No jobs in progress."),
    ]);
    setHtml(document.getElementById("lv-rejections"), table([
      { label: "Booking", render: (a) => cell(a.bookingId, "", true) },
      { label: "Specialist", render: (a) => cell(a.partnerUid, "", true) },
      { label: "Outcome", render: (a) => badge(a.status, "assignment") },
      { label: "Reason", render: (a) => h`<span class="small">${a.rejectionReason || DASH}</span>` },
      { label: "When", render: (a) => h`<span class="small muted">${relTime(a.updatedAt)}</span>` },
    ], d.recentRejections || [], { rowAction: "openBooking", rowArg: (a) => a.bookingId, empty: stateEmpty("No rejected or expired offers", "") }));
  },
};

/* Safety incidents ------------------------------------------------------------
 * SOS reports from the customer and worker apps. Response targets, escalation and the timeline are
 * computed by the server; the console shows them and records acknowledge / assign / resolve. */
const SEVERITY_TONES = { P0: "bad", P1: "warn", P2: "info" };
function incidentClosed(i) { return i.status === "RESOLVED" || i.status === "FALSE_ALARM"; }
function incidentResponse(i) {
  if (i.status === "REPORTED") {
    const triggeredAtMs = new Date(i.triggeredAt).getTime();
    const targetSeconds = i.targetResponseSeconds || 300;
    const { text, tone } = formatSlaCountdown(triggeredAtMs, targetSeconds);
    return h`<span class="badge sla-timer" data-sla-timer="true" data-triggered-at="${triggeredAtMs}" data-target-seconds="${targetSeconds}" data-tone="${tone}">${text}</span><div class="cell-sub">to acknowledge (SLA: 5 min)</div>`;
  }
  if (i.acknowledgedAt) return h`<span class="small">Acknowledged ${relTime(i.acknowledgedAt)}</span><div class="cell-sub">${i.acknowledgedBy || ""}</div>`;
  return h`<span class="small muted">${DASH}</span>`;
}
VIEWS.safety = {
  pollMs: 15000,
  state: { status: "REPORTED", page: 1 },
  mount(el) {
    setHtml(el, h`<div class="view">
      <div class="page-head"><div><p>SOS and safety reports, refreshed every 15 s. Acknowledge a new report within its response target, assign an owner, and close it with notes. Every step is recorded in the incident timeline and the audit log.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="kpis" id="sf-kpis">${kpiSkeletons(3)}</div>
      <div class="card">${cardHead("Incidents", "", seg("incidentFilter", this.state.status, [["REPORTED", "Needs response"], ["ACKNOWLEDGED", "Acknowledged"], ["INVESTIGATING", "Investigating"], ["RESOLVED", "Resolved"], ["FALSE_ALARM", "False alarm"], ["ALL", "All"]]))}<div id="sf-table">${stateLoading(4)}</div></div></div>`);
  },
  showError: viewErrorHandler(["sf-kpis", "sf-table"]),
  async load({ seq }) {
    const s = this.state;
    const r = await GET("/v1/admin/safety/incidents" + qs({ status: s.status, page: s.page, limit: 25 }));
    if (!current(seq)) return;
    const t = r.telemetry || {};
    const rows = r.data || [];
    if (s.status === "REPORTED") setNavCount("safety", Number((r.pagination || {}).total) || 0);
    safetyMonitor.update(t);
    setHtml(document.getElementById("sf-kpis"), [
      kpi("Unacknowledged P0", num(t.unacknowledgedP0Count), "Highest severity, no operator yet", { tone: t.unacknowledgedP0Count ? "bad" : "ok", action: "incidentFilter", args: ["REPORTED"] }),
      kpi("Past response target", num(t.escalatedCount), `Not acknowledged within ${num(Math.round((t.targetResponseSeconds || 300) / 60))} min`, { tone: t.escalatedCount ? "bad" : "ok", action: "incidentFilter", args: ["REPORTED"] }),
      kpi("In this list", num((r.pagination || {}).total), s.status === "ALL" ? "All incidents" : label(s.status)),
    ]);
    setHtml(document.getElementById("sf-table"), h`${table([
      { label: "Incident", render: (i) => cell(i.incidentId, `${fmtDateTime(i.triggeredAt)} · ${relTime(i.triggeredAt)}`, true) },
      { label: "Severity", render: (i) => h`<span class="badge" data-tone="${SEVERITY_TONES[i.severity] || "neutral"}">${i.severity || DASH}</span>` },
      { label: "Status", render: (i) => badge(i.status, "incident") },
      { label: "Response", render: (i) => incidentResponse(i) },
      { label: "Booking", render: (i) => i.bookingId ? h`<span class="mono small">${i.bookingId}</span>` : h`<span class="small muted">None</span>` },
      { label: "Reported by", render: (i) => cell(label(i.reporterRole), label(i.source)) },
      { label: "Owner", render: (i) => h`<span class="small">${i.assignedOperator || DASH}</span>` },
    ], rows, { rowAction: "openIncident", rowArg: (i) => i.incidentId, empty: stateEmpty(s.status === "REPORTED" ? "No incidents waiting for a response" : "No incidents for this filter", s.status === "REPORTED" ? "New SOS reports appear here within 15 seconds." : "") })}${pager(r.pagination, "incidentPage")}`);
  },
};
async function openIncident(incidentId) {
  const token = openDrawer(`Incident ${incidentId}`, "Loading…");
  try {
    const r = await GET(`/v1/admin/safety/incidents/${enc(incidentId)}`);
    const i = r.data || {};
    const b = i.booking || null;
    const loc = i.location && isNum(i.location.latitude) ? i.location : null;
    const timeline = Array.isArray(i.timeline) ? i.timeline : [];
    const body = h`
      <div class="page-actions"><span class="badge" data-tone="${SEVERITY_TONES[i.severity] || "neutral"}">${i.severity || DASH}</span> ${badge(i.status, "incident")} ${i.isEscalated ? h`<span class="badge" data-tone="bad">Past response target</span>` : ""}</div>
      ${i.isEscalated ? notice("bad", "Not acknowledged within the response target.", `Reported ${relTime(i.triggeredAt)}. Acknowledge it now and contact the reporter.`) : ""}
      ${section("Report", kv([
        ["Reported", `${fmtDateTime(i.triggeredAt)} IST · ${relTime(i.triggeredAt)}`],
        ["Reporter", `${label(i.reporterRole)}${i.reporterUid ? ` · ${i.reporterUid}` : ""}`],
        ["Source", label(i.source)],
        ["Emergency number shown", i.dialerTarget],
        ["Location", loc ? `${Number(loc.latitude).toFixed(5)}, ${Number(loc.longitude).toFixed(5)}${isNum(loc.accuracyMetres) ? ` (±${Math.round(loc.accuracyMetres)} m)` : ""}` : (i.telemetryMissing ? "Not shared by the device" : null)],
        ["Owner", i.assignedOperator],
        ["Acknowledged", i.acknowledgedAt ? `${fmtDateTime(i.acknowledgedAt)} by ${i.acknowledgedBy || DASH}` : "Not yet"],
        ["Resolution", i.resolvedAt ? `${label(i.status)} ${fmtDateTime(i.resolvedAt)} by ${i.resolvedBy || DASH}` : null],
        ["Resolution notes", i.resolutionNotes],
      ]))}
      ${section("People", kv([
        ["Customer", i.customer ? `${i.customer.displayName || DASH}${i.customer.phone ? ` · ${i.customer.phone}` : ""}` : null],
        ["Specialist", i.partner ? `${i.partner.fullName || DASH}${i.partner.phone ? ` · ${i.partner.phone}` : ""}` : null],
      ]))}
      ${section("Booking", b ? h`${kv([["Booking", h`<span class="mono">${b.bookingId}</span>`], ["Status", badge(b.status, "booking")], ["Address", addressLine(b.address)], ["Schedule", `${b.scheduledDate || DASH}${b.scheduledWindowStart ? ` · ${b.scheduledWindowStart}–${b.scheduledWindowEnd || ""}` : ""}`]])}${canView("bookings") ? h`<div class="page-actions">${btn("Open booking", "openBooking", [b.bookingId], { size: "sm" })}</div>` : ""}` : h`<p class="muted">${i.bookingId ? `Booking ${i.bookingId} was not found.` : "Not linked to a booking."}</p>`)}
      ${section("Timeline", timeline.length ? h`<ol class="timeline">${timeline.slice().reverse().map((e) => h`<li><div><div class="strong">${label(e.action)}</div><div class="small muted">${fmtDateTime(e.timestamp)} · ${e.performedBy || "system"}</div>${e.notes ? h`<div class="small">${e.notes}</div>` : ""}</div></li>`)}</ol>` : h`<p class="muted">No timeline entries.</p>`)}`;
    const id = i.incidentId || incidentId;
    const hasPartner = Boolean(i.partner || i.partnerUid);
    const foot = incidentClosed(i) ? h`<span class="small muted">This incident is closed as ${label(i.status).toLowerCase()}.</span>` : h`
      ${i.status === "REPORTED" ? btn("Acknowledge", "incidentAcknowledge", [id], { tone: "primary", perm: "support:write" }) : ""}
      ${btn(i.assignedOperator ? "Reassign" : "Assign owner", "incidentAssign", [id, i.assignedOperator || ""], { perm: "support:write" })}
      ${hasPartner ? btn("Evict specialist", "incidentEvictPartner", [id, (i.partner && i.partner.fullName) || i.partnerUid || ""], { tone: "danger", perm: "support:write" }) : ""}
      <span class="spacer"></span>
      ${btn("Close incident", "incidentResolve", [id], { tone: "danger", perm: "support:write" })}`;
    updateDrawer(token, body, foot, `Reported ${fmtDateTime(i.triggeredAt)} IST`);
  } catch (err) {
    updateDrawer(token, stateError(err), null, "");
  }
}
function afterIncidentMutation(incidentId) {
  safetyMonitor.probe();
  if (router.view === VIEWS.safety || router.view === VIEWS.overview) load(router.view, { silent: true });
  if (document.querySelector("#overlay-root .drawer")) openIncident(incidentId);
}
function incidentAcknowledge(incidentId) {
  confirmAction({
    title: `Acknowledge ${incidentId}`,
    message: "Confirms an operator has seen this report and is responding. The reporter's app is not changed.",
    confirmLabel: "Acknowledge",
    reason: { label: "Note (optional)", placeholder: "e.g. Called the customer; they are safe" },
    onConfirm: async (v) => {
      await POST(`/v1/admin/safety/incidents/${enc(incidentId)}/acknowledge`, { notes: v.reason || "" });
      toast(`${incidentId} acknowledged.`);
      afterIncidentMutation(incidentId);
    },
  });
}
function incidentAssign(incidentId, currentOwner) {
  openDialog({
    title: `Assign ${incidentId}`,
    submitLabel: "Assign",
    body: h`<p class="small muted">Assigning moves the incident to <strong>Investigating</strong>.</p>
      ${field("Owner", inputEl("assignedOperator", currentOwner, { placeholder: "Name or email of the responsible operator", required: true }))}
      ${field("Note", h`<textarea class="textarea" name="notes" maxlength="500"></textarea>`)}`,
    onSubmit: async (v) => {
      if (!v.assignedOperator) throw invalid("Enter who owns this incident.");
      await POST(`/v1/admin/safety/incidents/${enc(incidentId)}/assign`, { assignedOperator: v.assignedOperator, notes: v.notes });
      toast(`${incidentId} assigned to ${v.assignedOperator}.`);
      afterIncidentMutation(incidentId);
    },
  });
}
function incidentResolve(incidentId) {
  openDialog({
    title: `Close ${incidentId}`,
    submitLabel: "Close incident",
    tone: "danger",
    body: h`${field("Outcome", selectField("outcome", "RESOLVED", [["RESOLVED", "Resolved"], ["FALSE_ALARM", "False alarm"]]))}
      ${field("Resolution notes (required)", h`<textarea class="textarea" name="notes" maxlength="1000" placeholder="What happened and what was done"></textarea>`, "At least 5 characters. Closed incidents cannot be reopened here.")}`,
    onSubmit: async (v) => {
      if (!v.notes || v.notes.length < 5) throw invalid("Resolution notes must be at least 5 characters.");
      await POST(`/v1/admin/safety/incidents/${enc(incidentId)}/resolve`, { outcome: v.outcome, notes: v.notes });
      toast(`${incidentId} closed as ${label(v.outcome).toLowerCase()}.`);
      afterIncidentMutation(incidentId);
    },
  });
}
function incidentEvictPartner(incidentId, partnerName) {
  openDialog({
    title: "Evict specialist from duty",
    submitLabel: "Evict Specialist",
    tone: "danger",
    body: h`<p class="small muted">Instantly suspends the specialist's account (${partnerName || incidentId}), cancels any active assignment, unseats the booking to ASSIGNMENT_FAILED, terminates location tracking sessions, and sends a safety alert.</p>
      ${field("Eviction reason (required)", h`<textarea class="textarea" name="reason" maxlength="500" placeholder="e.g. Safety policy violation reported during SOS call" required></textarea>`, "Must be at least 5 characters.")}`,
    onSubmit: async (v) => {
      if (!v.reason || v.reason.trim().length < 5) throw invalid("Eviction reason must be at least 5 characters.");
      await POST(`/v1/admin/safety/incidents/${enc(incidentId)}/evict-partner`, { reason: v.reason.trim() });
      toast("Specialist evicted and account suspended.");
      afterIncidentMutation(incidentId);
    },
  });
}

/* Customers ----------------------------------------------------------------- */
VIEWS.customers = {
  state: { search: "", page: 1 },
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Customer accounts with booking activity. Select a customer for recent bookings and device sessions.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="card"><div class="toolbar">${searchBox("customerSearch", this.state.search, "Search name, phone or customer ID")}</div><div id="cu-table">${stateLoading(6)}</div></div></div>`);
  },
  showError: viewErrorHandler(["cu-table"]),
  async load({ seq }) {
    const res = await GET("/v1/admin/customers" + qs({ search: this.state.search, page: this.state.page, limit: 25 }));
    if (!current(seq)) return;
    setHtml(document.getElementById("cu-table"), h`${table([
      { label: "Customer", render: (c) => cell(c.displayName, c.uid) },
      { label: "Phone", render: (c) => h`<span class="mono">${c.phone || DASH}</span>` },
      { label: "Locality", render: (c) => h`<span class="small">${c.primaryLocality || DASH}</span>` },
      { label: "Bookings", align: "right", render: (c) => h`<span class="num">${num(c.bookings)}</span>` },
      { label: "Completed", align: "right", render: (c) => h`<span class="num">${num(c.completed)}</span>` },
      { label: "Paid", align: "right", render: (c) => h`<span class="num">${inr(c.paidPaise)}</span>` },
      { label: "Last booking", render: (c) => h`<span class="small muted">${c.lastBookingAt ? relTime(c.lastBookingAt) : "Never"}</span>` },
      { label: "Joined", render: (c) => h`<span class="small muted">${fmtDate(c.createdAt)}</span>` },
    ], res.data || [], { rowAction: "openCustomer", rowArg: (c) => c.uid, empty: stateEmpty("No customers found", "") })}${pager(res.pagination, "customerPage")}`);
  },
};
async function openCustomer(uid) {
  const token = openDrawer("Customer", uid);
  try {
    const [bk, ss] = await Promise.all([
      can("dispatch:read") ? attempt(GET("/v1/admin/bookings" + qs({ search: uid, limit: 10 }))) : Promise.resolve(null),
      attempt(GET(`/v1/admin/users/${enc(uid)}/sessions`)),
    ]);
    const sessions = ss.ok ? ss.data.data || [] : [];
    const body = h`
      ${bk ? section("Recent bookings", bk.ok ? table([
        { label: "Booking", render: (b) => cell(b.bookingId, fmtDateTime(b.createdAt), true) },
        { label: "Status", render: (b) => badge(b.status, "booking") },
        { label: "Amount", align: "right", render: (b) => h`<span class="num">${inr(b.totalPaise)}</span>` },
      ], bk.data.data || [], { rowAction: "openBooking", rowArg: (b) => b.bookingId, empty: stateEmpty("No bookings", "") }) : stateError(bk.error)) : ""}
      ${section("Device sessions", ss.ok ? table([
        { label: "Device", render: (s) => cell(s.deviceModel || "Unknown device", `${label(s.platform)}${s.appVersion ? " · v" + s.appVersion : ""}`) },
        { label: "Last active", render: (s) => h`<span class="small muted">${relTime(s.lastActiveAt)}</span>` },
        { label: "Status", render: (s) => s.isActive ? h`<span class="badge" data-tone="ok">Active</span>` : h`<span class="badge">Revoked</span>` },
        { label: "", align: "right", render: (s) => s.isActive ? btn("Revoke", "revokeSession", [s.sessionId], { size: "sm", tone: "danger", perm: "support:write" }) : "" },
      ], sessions, { empty: stateEmpty("No device sessions", "") }) : stateError(ss.error))}`;
    const foot = sessions.some((s) => s.isActive) ? btn("Revoke all sessions", "revokeAllSessions", [uid], { tone: "danger", perm: "support:write" }) : null;
    updateDrawer(token, body, foot);
  } catch (err) {
    updateDrawer(token, stateError(err), null);
  }
}

/* Partners ------------------------------------------------------------------ */
const PARTNER_STATUS_OPTIONS = [["ALL", "All verification states"], ["APPROVED", "Approved"], ["SUBMITTED", "Submitted"], ["UNDER_REVIEW", "Under review"], ["ADDITIONAL_INFO_REQUIRED", "Info required"], ["DRAFT", "Draft"], ["SUSPENDED", "Suspended"], ["REJECTED", "Rejected"]];
VIEWS.partners = {
  state: { search: "", status: "ALL", duty: "ALL", page: 1 },
  mount(el) {
    const s = this.state;
    setHtml(el, h`<div class="view">
      <div class="page-head"><div><p>Specialist roster with live duty state, KYC status, measured ratings and pending payouts. Bank and identity numbers are masked by the server.</p></div>
        <div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span>${btn("Onboard partner", "partnerOnboard", [], { tone: "primary", perm: "partners:write" })}</div></div>
      <div class="kpi-section"><h2>Verification queue</h2><div class="kpis" id="pt-queue">${kpiSkeletons(4)}</div></div>
      <div class="card"><div class="toolbar">${searchBox("partnerSearch", s.search, "Search name, phone, service or ID")}
        ${selectEl("partnerStatus", s.status, PARTNER_STATUS_OPTIONS, "Verification status")}
        ${seg("partnerDuty", s.duty, [["ALL", "All"], ["AVAILABLE", "Available"], ["BUSY", "Busy"], ["OFFLINE", "Offline"]])}
        ${s.status !== "ALL" || s.duty !== "ALL" || s.search ? btn("Clear filters", "partnerClear", [], { size: "sm", icon: "x" }) : ""}</div>
        <div id="pt-table">${stateLoading(6)}</div></div></div>`);
  },
  showError: viewErrorHandler(["pt-table", "pt-queue"]),
  async load({ seq }) {
    const s = this.state;
    // Queue counts come from the server's own filter (pagination.total), one bounded request each.
    const count = (status, dutyStatus) => attempt(GET("/v1/admin/partners" + qs({ status, dutyStatus, limit: 1 })));
    const [res, submitted, review, info, available] = await Promise.all([
      GET("/v1/admin/partners" + qs({ search: s.search, status: s.status, dutyStatus: s.duty, page: s.page, limit: 25 })),
      count("SUBMITTED"), count("UNDER_REVIEW"), count("ADDITIONAL_INFO_REQUIRED"), count("APPROVED", "AVAILABLE"),
    ]);
    if (!current(seq)) return;
    const total = (r) => (r.ok ? (r.data.pagination || {}).total : null);
    const q = (title, r, hint, patch, tone) => kpi(title, num(total(r)), hint, { tone: total(r) ? tone : "", action: "partnerQueue", args: [patch.status, patch.duty || "ALL"] });
    setHtml(document.getElementById("pt-queue"), [
      q("Submitted", submitted, "Applications waiting for a first review", { status: "SUBMITTED" }, "warn"),
      q("Under review", review, "Documents being checked", { status: "UNDER_REVIEW" }, "warn"),
      q("Info required", info, "Waiting on the partner", { status: "ADDITIONAL_INFO_REQUIRED" }, "info"),
      q("Available now", available, "Approved, online, no active job", { status: "APPROVED", duty: "AVAILABLE" }, "ok"),
    ]);
    setHtml(document.getElementById("pt-table"), h`${table([
      { label: "Partner", render: (p) => h`${cell(p.fullName, p.uid)}${p.isDemoAccount ? h`<span class="badge" data-tone="warn" title="Seeded demo account, not a real specialist">DEMO</span>` : ""}` },
      { label: "Phone", render: (p) => h`<span class="mono">${p.phone || DASH}</span>` },
      { label: "Service", render: (p) => h`<span class="small">${label(p.primaryService)}</span>` },
      { label: "Duty", render: (p) => h`${badge(p.dutyState, "duty")}${p.activeAssignment ? h`<div class="cell-sub mono">${p.activeAssignment.bookingId} · ${label(p.activeAssignment.status)}</div>` : ""}` },
      { label: "Verification", render: (p) => badge(p.verificationStatus, "partner") },
      { label: "Rating", render: (p) => isNum(p.rating) ? h`<span class="num">${Number(p.rating).toFixed(1)}★</span><div class="cell-sub">${num(p.reviewCount)} review(s)</div>` : h`<span class="small muted">No ratings</span>` },
      { label: "Pending payout", align: "right", render: (p) => h`<span class="num">${inr(p.pendingPayoutPaise)}</span>` },
      { label: "Dispatchable", render: (p) => p.eligibility && p.eligibility.isEligible ? h`<span class="badge" data-tone="ok">Yes</span>` : h`<span class="small muted">${label((p.eligibility && p.eligibility.reason) || "No")}</span>` },
    ], res.data || [], { rowAction: "openPartner", rowArg: (p) => p.uid, empty: s.status !== "ALL" || s.duty !== "ALL" || s.search
      ? h`<div class="state">${icon("inbox")}<h3>No partners match these filters</h3>${btn("Clear filters", "partnerClear", [], { size: "sm" })}</div>`
      : stateEmpty("No partners yet", "Onboard a partner to start building supply.") })}${pager(res.pagination, "partnerPage")}`);
  },
};
async function openPartner(uid) {
  const token = openDrawer("Partner", uid);
  try {
    const [kycRes, payoutsRes] = await Promise.all([GET(`/v1/admin/partners/${enc(uid)}/kyc`), can("finance:read") ? attempt(GET("/v1/admin/payouts" + qs({ partnerUid: uid, limit: 10 }))) : Promise.resolve(null)]);
    const { partner: p = {}, kyc = {}, allowedTransitions = [] } = kycRes.data || {};
    const bank = kyc.bankAccount || {};
    const docs = kyc.documents || [];
    const bg = kyc.backgroundCheck || {};
    const body = h`
      <div class="page-actions">${badge(p.verificationStatus, "partner")} ${p.isOnline ? h`<span class="badge" data-tone="ok">Online</span>` : h`<span class="badge">Offline</span>`} ${p.isDemoAccount ? h`<span class="badge" data-tone="warn">DEMO</span>` : ""}</div>
      ${p.isDemoAccount ? notice("warn", "Demo account.", "Seeded for testing (isDemoAccount). It is not a real specialist; do not count it as supply.") : ""}
      ${section("Profile", kv([
        ["Name", p.fullName], ["Phone", p.phone], ["Partner ID", h`<span class="mono">${p.uid}</span>`],
        ["Primary service", label(p.primaryService)], ["Skills", (p.skills || []).join(", ")],
        ["Zones", (p.zones || []).join(", ")], ["Service radius", isNum(p.serviceRadiusKm) ? `${p.serviceRadiusKm} km` : null],
        ["Rating", isNum(p.rating) ? `${Number(p.rating).toFixed(1)} / 5 from ${num(p.reviewCount)} review(s)` : "No ratings yet"],
        ["Onboarding step", label(kyc.onboardingStep)], ["Last reviewed", p.reviewedAt ? `${fmtDateTime(p.reviewedAt)} by ${p.reviewerUid || DASH}` : null],
      ]))}
      ${section("Bank account (payouts)", h`${kv([
        ["Status", badge(bank.verificationStatus || "NOT_SUBMITTED", "kyc")], ["Account", bank.maskedAccountNumber ? h`<span class="mono">${bank.maskedAccountNumber}</span>` : "Not provided"],
        ["IFSC", bank.ifscCode ? h`<span class="mono">${bank.ifscCode}</span>` : null], ["Holder", bank.accountHolderName], ["Bank", [bank.bankName, bank.branchName].filter(Boolean).join(" · ")],
      ])}${bank.maskedAccountNumber || bank.ifscCode ? h`<div class="page-actions">${btn("Verify bank", "partnerBank", [uid, "VERIFIED"], { size: "sm", perm: "partners:write" })}${btn("Reject bank", "partnerBank", [uid, "REJECTED"], { size: "sm", tone: "danger", perm: "partners:write" })}</div>` : ""}`)}
      ${section("Identity documents", docs.length ? table([
        { label: "Type", render: (d) => label(d.documentType) },
        { label: "Number", render: (d) => h`<span class="mono">${d.documentNumber || DASH}</span>` },
        { label: "File", render: (d) => d.documentUrl ? h`<a href="${raw(safeUrl(d.documentUrl))}" target="_blank" rel="noopener noreferrer">View ${icon("external", "icon icon-sm")}</a>` : DASH },
        { label: "Status", render: (d) => badge(d.verificationStatus, "kyc") },
        { label: "", align: "right", render: (d) => h`<div class="row-actions">${btn("Verify", "partnerDoc", [uid, d.documentType, "VERIFIED"], { size: "sm", perm: "partners:write" })}${btn("Reject", "partnerDoc", [uid, d.documentType, "REJECTED"], { size: "sm", tone: "danger", perm: "partners:write" })}</div>` },
      ], docs) : h`<p class="muted">No identity documents submitted.</p>`)}
      ${section("Background verification", kv([
        ["Status", badge(bg.status || "NOT_SUBMITTED", "kyc")], ["Police check", badge(bg.policeVerificationStatus || "NOT_SUBMITTED", "kyc")],
        ["Agency", bg.agencyName], ["Report", bg.reportUrl ? h`<a href="${raw(safeUrl(bg.reportUrl))}" target="_blank" rel="noopener noreferrer">View report ${icon("external", "icon icon-sm")}</a>` : null],
      ]))}
      ${payoutsRes ? section("Recent payouts", payoutsRes.ok ? table([
        { label: "Payout", render: (po) => cell(po.payoutId, fmtDate(po.createdAt), true) },
        { label: "Jobs", align: "right", render: (po) => num((po.bookingIds || []).length) },
        { label: "Net", align: "right", render: (po) => h`<span class="num strong">${inr2(po.netPayoutPaise)}</span>` },
        { label: "Status", render: (po) => badge(po.status, "payout") },
      ], payoutsRes.data.data || [], { empty: stateEmpty("No payouts yet", "") }) : stateError(payoutsRes.error)) : ""}`;
    const canEvict = p.verificationStatus !== "SUSPENDED" && (p.dutyState !== "OFFLINE" || p.verificationStatus === "APPROVED");
    const foot = h`
      ${allowedTransitions.length ? btn("Change verification status", "partnerTransition", [uid, p.verificationStatus, allowedTransitions], { tone: "primary", perm: "partners:write" }) : h`<span class="small muted">No verification transitions are available from ${label(p.verificationStatus)}.</span>`}
      ${canEvict ? btn("Evict from duty", "partnerEvict", [uid, p.fullName || uid], { tone: "danger", perm: "partners:write" }) : ""}`;
    updateDrawer(token, body, foot, p.fullName || uid);
  } catch (err) {
    updateDrawer(token, stateError(err), null);
  }
}
function partnerTransition(uid, from, transitions) {
  openDialog({
    title: "Change verification status",
    submitLabel: "Apply",
    body: h`<p class="small muted">Current: ${badge(from, "partner")}. Only transitions the server's KYC state machine allows are offered.</p>
      ${field("New status", selectField("status", transitions[0], transitions.map((t) => [t, label(t)])))}
      ${field("Audit note", h`<textarea class="textarea" name="notes" maxlength="500" placeholder="e.g. Documents checked against originals"></textarea>`)}`,
    onSubmit: async (v) => {
      await POST(`/v1/admin/partners/${enc(uid)}/verification-status`, { status: v.status, notes: v.notes });
      toast(`Partner is now ${label(v.status)}.`);
      openPartner(uid);
      if (router.view === VIEWS.partners) load(VIEWS.partners, { silent: true });
    },
  });
}
function partnerEvict(uid, partnerName) {
  openDialog({
    title: "Evict specialist from duty",
    submitLabel: "Evict Specialist",
    tone: "danger",
    body: h`<p class="small muted">Instantly evicts ${partnerName || uid} from duty: sets duty state to OFFLINE, sets verification status to SUSPENDED, cancels any active assignments, and records an audit log.</p>
      ${field("Eviction reason (required)", h`<textarea class="textarea" name="reason" maxlength="500" placeholder="e.g. Disciplinary suspension or safety policy violation" required></textarea>`, "Must be at least 5 characters.")}`,
    onSubmit: async (v) => {
      if (!v.reason || v.reason.trim().length < 5) throw invalid("Eviction reason must be at least 5 characters.");
      await POST(`/v1/admin/partners/${enc(uid)}/evict`, { reason: v.reason.trim() });
      toast(`${partnerName || uid} evicted and suspended.`);
      openPartner(uid);
      if (router.view === VIEWS.partners) load(VIEWS.partners, { silent: true });
    },
  });
}
function partnerDoc(uid, documentType, status) {
  confirmAction({
    title: `${status === "VERIFIED" ? "Verify" : "Reject"} ${label(documentType)}`,
    message: `Mark this ${label(documentType)} as ${label(status).toLowerCase()}.`,
    confirmLabel: status === "VERIFIED" ? "Verify" : "Reject",
    tone: status === "VERIFIED" ? "primary" : "danger",
    reason: { label: "Note", required: status === "REJECTED", placeholder: status === "REJECTED" ? "Why the document was rejected" : "Optional" },
    onConfirm: async (v) => {
      await POST(`/v1/admin/partners/${enc(uid)}/kyc/verify-document`, { documentType, status, notes: v.reason || `Admin marked ${documentType} as ${status}` });
      toast(`${label(documentType)} marked ${label(status).toLowerCase()}.`);
      openPartner(uid);
    },
  });
}
function partnerBank(uid, status) {
  confirmAction({
    title: `${status === "VERIFIED" ? "Verify" : "Reject"} bank account`,
    message: "Bank verification is required before the partner can receive payouts.",
    confirmLabel: status === "VERIFIED" ? "Verify" : "Reject",
    tone: status === "VERIFIED" ? "primary" : "danger",
    reason: { label: "Note", required: status === "REJECTED" },
    onConfirm: async (v) => {
      await POST(`/v1/admin/partners/${enc(uid)}/kyc/verify-bank`, { status, notes: v.reason || `Admin marked bank account as ${status}` });
      toast(`Bank account marked ${label(status).toLowerCase()}.`);
      openPartner(uid);
    },
  });
}
function partnerOnboard() {
  openDialog({
    title: "Onboard a partner",
    submitLabel: "Create partner",
    body: h`<p class="small muted">New partners start in <strong>Under review</strong> and must pass KYC before they can be dispatched.</p>
      <div class="form-grid">${field("Full name", inputEl("fullName", "", { required: true }))}${field("Mobile number", inputEl("phone", "", { placeholder: "+91…", required: true }))}
      ${field("Primary service", selectField("primaryService", "general-housekeeping", [["general-housekeeping", "General housekeeping"], ["utensil-washing", "Utensil washing"], ["floor-cleaning", "Floor cleaning"], ["routine-kitchen-cleanup", "Kitchen cleanup"], ["Cooking", "Cooking"]]))}
      ${field("Zones", inputEl("zones", "", { placeholder: "Comma separated, e.g. greater-noida" }), "Service-area identifiers")}</div>`,
    onSubmit: async (v) => {
      if (!v.fullName || !v.phone) throw invalid("Name and phone are required.");
      if (!/^\+?[0-9 ]{10,15}$/.test(v.phone)) throw invalid("Enter a valid phone number.");
      const r = await POST("/v1/admin/partners", { fullName: v.fullName, phone: v.phone.replace(/\s+/g, ""), primaryService: v.primaryService, zones: v.zones.split(",").map((z) => z.trim()).filter(Boolean) });
      toast(`Created ${r.data.fullName} (${label(r.data.verificationStatus)}).`);
      load(VIEWS.partners, { silent: true });
    },
  });
}

/* Support & reviews ----------------------------------------------------------- */
VIEWS.support = {
  state: { status: "ALL" },
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Customer issues and post-service reviews.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="card">${cardHead("Support tickets", "Triage escalations, delays and disputes", seg("ticketFilter", this.state.status, [["ALL", "All"], ["OPEN", "Open"], ["IN_PROGRESS", "In progress"], ["RESOLVED", "Resolved"], ["CLOSED", "Closed"]]))}<div id="sp-tickets">${stateLoading(4)}</div></div>
      <div class="card">${cardHead("Customer reviews", "Ratings submitted after completed services")}<div id="sp-reviews">${stateLoading(4)}</div></div></div>`);
  },
  showError: viewErrorHandler(["sp-tickets", "sp-reviews"]),
  async load({ seq }) {
    const [t, r] = await Promise.all([GET("/v1/admin/support/tickets" + qs({ status: this.state.status })), GET("/v1/admin/reviews")]);
    if (!current(seq)) return;
    const tickets = t.data || [];
    if (this.state.status === "ALL") setNavCount("support", tickets.filter((x) => x.status === "OPEN").length);
    setHtml(document.getElementById("sp-tickets"), table([
      { label: "Ticket", render: (x) => cell(x.ticketId, fmtDateTime(x.createdAt), true) },
      { label: "Customer", render: (x) => cell(x.customerName || x.customerUid, x.customerPhone || "") },
      { label: "Category", render: (x) => h`<span class="small">${label(x.category)}</span>` },
      { label: "Subject", render: (x) => h`<div class="cell-main">${x.subject}</div><div class="cell-sub">${x.description}</div>${x.resolutionNote ? h`<div class="cell-sub">Note: ${x.resolutionNote}</div>` : ""}` },
      { label: "Booking", render: (x) => x.linkedBooking ? h`<span class="mono small">${x.linkedBooking.bookingId}</span><div class="cell-sub">${label(x.linkedBooking.status)} · ${inr(x.linkedBooking.totalPaise)}</div>` : (x.bookingId ? h`<span class="mono small">${x.bookingId}</span>` : DASH) },
      { label: "Priority", render: (x) => badge(x.priority, "priority") },
      { label: "Status", render: (x) => badge(x.status, "ticket") },
      { label: "", align: "right", render: (x) => btn("Triage", "ticketTriage", [x.ticketId, x.status, x.resolutionNote || "", x.bookingId || ""], { size: "sm", perm: "support:write" }) },
    ], tickets, { empty: stateEmpty("No tickets for this filter", "") }));
    setHtml(document.getElementById("sp-reviews"), table([
      { label: "Booking", render: (x) => cell(x.bookingId, fmtDate(x.createdAt), true) },
      { label: "Customer", render: (x) => h`<span class="mono small">${x.customerUid}</span>` },
      { label: "Rating", render: (x) => h`<span class="num strong">${num(x.rating)} / 5</span>` },
      { label: "Comment", render: (x) => x.text ? h`<span class="small">${x.text}</span>` : h`<span class="small muted">No written feedback</span>` },
      { label: "Issues", render: (x) => (x.issueCategories || []).length ? h`${(x.issueCategories || []).map((c) => h`<span class="badge" data-tone="warn">${label(c)}</span> `)}` : h`<span class="small muted">None</span>` },
    ], r.data || [], { empty: stateEmpty("No reviews yet", "") }));
  },
};
function ticketTriage(ticketId, status, note, bookingId) {
  openDialog({
    title: `Triage ticket ${ticketId}`,
    submitLabel: "Save",
    body: h`${field("Status", selectField("status", status || "IN_PROGRESS", [["OPEN", "Open"], ["IN_PROGRESS", "In progress"], ["RESOLVED", "Resolved"], ["CLOSED", "Closed"]]))}
      ${field("Resolution note", h`<textarea class="textarea" name="resolutionNote" maxlength="1000">${note}</textarea>`)}
      ${bookingId ? h`<div class="notice">${icon("info")}<div>Linked booking <span class="mono">${bookingId}</span>. Refunds are issued from the booking${can("dispatch:read") ? h` — <button class="btn btn-sm" type="button" ${act("ticketOpenBooking", bookingId)}>Open booking</button>` : "."}</div></div>` : ""}`,
    onSubmit: async (v) => {
      await POST(`/v1/admin/support/tickets/${enc(ticketId)}/status`, { status: v.status, resolutionNote: v.resolutionNote });
      toast(`Ticket ${ticketId} set to ${label(v.status).toLowerCase()}.`);
      load(VIEWS.support, { silent: true });
    },
  });
}

/* Service catalogue ----------------------------------------------------------- */
VIEWS.catalogue = {
  services: [],
  bundles: [],
  categories: [],
  state: {
    search: "",
    categoryId: "ALL",
    status: "ALL",
    availability: "ALL",
    sortBy: "name",
    sortOrder: "asc",
    page: 1,
    limit: 25,
  },
  mount(el) {
    const s = this.state;
    const catOptions = [["ALL", "All categories"], ...(this.categories || []).map((c) => [c.id || c.name, c.name || c.id])];
    const statusOptions = [
      ["ALL", "All statuses"],
      ["ACTIVE", "Active"],
      ["DRAFT", "Draft"],
      ["PAUSED", "Paused"],
      ["UNAVAILABLE", "Unavailable"],
      ["RETIRED", "Retired"],
    ];
    const availOptions = [
      ["ALL", "All availability"],
      ["BOOKABLE", "Bookable now"],
      ["COMING_SOON", "Coming soon (Draft)"],
      ["HIDDEN", "Hidden from app"],
    ];
    const sortOptions = [
      ["name:asc", "Name (A → Z)"],
      ["name:desc", "Name (Z → A)"],
      ["price:asc", "Starting price (low → high)"],
      ["price:desc", "Starting price (high → low)"],
      ["activeBookings:desc", "Active bookings (high → low)"],
      ["totalBookings:desc", "Total bookings (high → low)"],
    ];
    const currentSort = `${s.sortBy}:${s.sortOrder}`;

    setHtml(el, h`<div class="view">
      <div class="page-head">
        <div>
          <h2>Service Catalogue</h2>
          <p>Marketplace operations control: service lifecycle, pricing models, options, add-ons, and bundles.</p>
        </div>
        <div class="page-actions">
          ${btn("Add service", "serviceCreate", [], { tone: "primary", icon: "plus", perm: "catalogue:write" })}
          <span class="sync-note" data-sync-note>Loading…</span>
        </div>
      </div>

      <div class="kpis" id="ct-kpis">
        ${kpiSkeletons(4)}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Services</h2>
            <p class="card-sub">Active services accept bookings; draft or paused services remain in preview or coming-soon state.</p>
          </div>
          <div class="page-actions">
            ${btn("Refresh", "refreshView", [], { size: "sm" })}
          </div>
        </div>

        <div class="toolbar">
          ${searchBox("catalogueSearch", s.search, "Search services by name, slug or description…")}
          ${selectEl("catalogueCategory", s.categoryId, catOptions, "Filter by category")}
          ${selectEl("catalogueStatus", s.status, statusOptions, "Filter by status")}
          ${selectEl("catalogueAvailability", s.availability, availOptions, "Filter by availability")}
          ${selectEl("catalogueSort", currentSort, sortOptions, "Sort services")}
        </div>

        <div id="ct-services">${stateLoading(6)}</div>
        <div id="ct-services-pager"></div>
      </div>

      <div class="card">
        ${cardHead("Bundles", "Multi-service packages shown on the customer home screen")}
        <div id="ct-bundles">${stateLoading(3)}</div>
      </div>
    </div>`);
  },
  showError: viewErrorHandler(["ct-services", "ct-bundles"]),
  async load({ seq }) {
    const [s, b, c] = await Promise.all([
      GET("/v1/admin/services"),
      GET("/v1/admin/bundles"),
      GET("/v1/admin/categories").catch(() => ({ data: [] })),
    ]);
    if (!current(seq)) return;
    this.services = s.data || [];
    this.bundles = b.data || [];
    this.categories = c.data || [];
    this.render();
  },
  render() {
    const fromPrice = (svc) => {
      if (isNum(svc.basePricePaise)) return Number(svc.basePricePaise);
      const prices = (svc.taskOptions || []).map((o) => o.unitPaise).filter(isNum);
      return prices.length ? Math.min(...prices) : 0;
    };

    const totalCount = this.services.length;
    const activeCount = this.services.filter((x) => (x.operationalStatus === "ACTIVE" || (!x.operationalStatus && x.isActive && !x.isDraftOnly)) && !x.isRetired).length;
    const draftCount = this.services.filter((x) => x.operationalStatus === "DRAFT" || x.operationalStatus === "PAUSED" || (x.isDraftOnly && !x.isRetired)).length;
    const retiredCount = this.services.filter((x) => x.operationalStatus === "RETIRED" || x.isRetired).length;

    const kpiEl = document.getElementById("ct-kpis");
    if (kpiEl) {
      setHtml(kpiEl, h`
        ${kpi("Total services", num(totalCount), "All configured catalogue services")}
        ${kpi("Active & bookable", num(activeCount), "Taking customer orders", { tone: "ok" })}
        ${kpi("Draft / paused", num(draftCount), "Offline or preview only", { tone: "warn" })}
        ${kpi("Retired", num(retiredCount), "Historical retention only", { tone: "neutral" })}
      `);
    }

    const catSelect = document.querySelector('select[data-change-action="catalogueCategory"]');
    if (catSelect && catSelect.options.length <= 1 && this.categories.length > 0) {
      const currentVal = this.state.categoryId;
      const opts = [["ALL", "All categories"], ...this.categories.map((c) => [c.id || c.name, c.name || c.id])];
      setHtml(catSelect, h`${opts.map(([v, t]) => h`<option value="${v}"${v === currentVal ? raw(" selected") : ""}>${t}</option>`)}`);
    }

    const q = (this.state.search || "").toLowerCase();
    let filtered = this.services.filter((x) => {
      if (q) {
        const matchesName = x.name && x.name.toLowerCase().includes(q);
        const matchesSlug = x.slug && x.slug.toLowerCase().includes(q);
        const matchesDesc = x.description && x.description.toLowerCase().includes(q);
        if (!matchesName && !matchesSlug && !matchesDesc) return false;
      }
      if (this.state.categoryId !== "ALL" && x.categoryId !== this.state.categoryId) {
        return false;
      }
      const op = x.operationalStatus || (x.isRetired ? "RETIRED" : x.isActive && !x.isDraftOnly ? "ACTIVE" : "DRAFT");
      if (this.state.status !== "ALL" && op !== this.state.status) {
        return false;
      }
      if (this.state.availability === "BOOKABLE") {
        if (!x.isActive || x.isDraftOnly || x.isRetired || op !== "ACTIVE") return false;
      } else if (this.state.availability === "COMING_SOON") {
        if (!x.isDraftOnly || x.isRetired) return false;
      } else if (this.state.availability === "HIDDEN") {
        if (x.isActive) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      let cmp = 0;
      if (this.state.sortBy === "name") {
        cmp = String(a.name || "").localeCompare(String(b.name || ""));
      } else if (this.state.sortBy === "price") {
        cmp = fromPrice(a) - fromPrice(b);
      } else if (this.state.sortBy === "activeBookings") {
        cmp = (a.activeBookingsCount || 0) - (b.activeBookingsCount || 0);
      } else if (this.state.sortBy === "totalBookings") {
        cmp = (a.totalBookingsCount || 0) - (b.totalBookingsCount || 0);
      }
      return this.state.sortOrder === "desc" ? -cmp : cmp;
    });

    const total = filtered.length;
    const page = this.state.page || 1;
    const limit = this.state.limit || 25;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const fromIdx = (safePage - 1) * limit;
    const paged = filtered.slice(fromIdx, fromIdx + limit);

    const ctServices = document.getElementById("ct-services");
    if (ctServices) {
      setHtml(ctServices, table([
        {
          label: "Service",
          render: (x) => {
            const emoji = x.badgeEmoji ? x.badgeEmoji + " " : "";
            const dur = x.durationMinutes ? `${x.durationMinutes} min` : "60 min";
            return h`<div>
              <div class="strong">${emoji}${x.name}</div>
              <div class="small muted mono">${x.slug} · ${dur}</div>
              ${x.scope ? h`<div class="small muted">${x.scope}</div>` : ""}
            </div>`;
          },
        },
        {
          label: "Category",
          render: (x) => h`<span class="badge plain">${label(x.categoryId || "General")}</span>`,
        },
        {
          label: "Pricing",
          render: (x) => {
            const model = label(x.pricingModel || "FIXED_TASK");
            const unit = x.unitLabel ? ` / ${x.unitLabel}` : "";
            const minP = fromPrice(x);
            return h`<div>
              <div class="small strong">${model}${unit}</div>
              <div class="small muted">From <span class="num">${inr(minP)}</span></div>
            </div>`;
          },
        },
        {
          label: "Status",
          render: (x) => {
            const op = x.operationalStatus || (x.isRetired ? "RETIRED" : x.isActive && !x.isDraftOnly ? "ACTIVE" : "DRAFT");
            const tones = { ACTIVE: "ok", DRAFT: "warn", PAUSED: "warn", UNAVAILABLE: "bad", RETIRED: "neutral" };
            return h`<span class="badge" data-tone="${tones[op] || "neutral"}">${label(op)}</span>`;
          },
        },
        {
          label: "Visibility",
          render: (x) => {
            if (x.isRetired) return h`<span class="badge plain">Withdrawn</span>`;
            return x.isActive
              ? h`<span class="badge" data-tone="ok">Visible</span>`
              : h`<span class="badge" data-tone="neutral">Hidden</span>`;
          },
        },
        {
          label: "Booking",
          render: (x) => {
            if (x.isRetired) return h`<span class="small muted">Retired</span>`;
            if (x.isDraftOnly) return h`<span class="badge" data-tone="warn">Coming Soon</span>`;
            if (!x.isActive) return h`<span class="small muted">Unavailable</span>`;
            return h`<span class="badge" data-tone="ok">Bookable</span>`;
          },
        },
        {
          label: "Activity",
          align: "right",
          render: (x) => h`<div>
            <div class="small strong num">${num(x.activeBookingsCount || 0)} active</div>
            <div class="small muted num">${num(x.totalBookingsCount || 0)} total</div>
          </div>`,
        },
        {
          label: "Actions",
          align: "right",
          render: (x) => {
            const isRet = Boolean(x.isRetired || x.operationalStatus === "RETIRED");
            const op = x.operationalStatus || (isRet ? "RETIRED" : x.isActive && !x.isDraftOnly ? "ACTIVE" : "DRAFT");
            return h`<div class="btns right">
              ${btn("Configure", "serviceEdit", [x.slug], { size: "sm", perm: "catalogue:write" })}
              ${btn("Options", "serviceOptionsDrawer", [x.slug], { size: "sm", perm: "catalogue:read" })}
              ${op === "ACTIVE"
                ? btn("Pause", "serviceSetStatus", [x.slug, "PAUSED"], { size: "sm", tone: "warn", perm: "catalogue:write" })
                : op === "PAUSED" || op === "UNAVAILABLE"
                ? btn("Activate", "serviceSetStatus", [x.slug, "ACTIVE"], { size: "sm", tone: "ok", perm: "catalogue:write" })
                : op === "DRAFT"
                ? btn("Activate", "serviceSetStatus", [x.slug, "ACTIVE"], { size: "sm", tone: "primary", perm: "catalogue:write" })
                : btn("Restore", "serviceRestore", [x.slug, x.name], { size: "sm", tone: "info", perm: "catalogue:write" })}
              ${btn("Duplicate", "serviceDuplicateDialog", [x.slug, x.name], { size: "sm", perm: "catalogue:write" })}
              ${!isRet ? btn("Retire", "serviceRetireDialog", [x.slug, x.name], { size: "sm", tone: "bad", perm: "catalogue:write" }) : ""}
            </div>`;
          },
        },
      ], paged, { empty: stateEmpty("No services match the criteria", "Try adjusting your search terms or filters.") }));
    }

    const pagerEl = document.getElementById("ct-services-pager");
    if (pagerEl) {
      setHtml(pagerEl, pager({ total, page: safePage, limit, totalPages }, "cataloguePage"));
    }

    const ctBundles = document.getElementById("ct-bundles");
    if (ctBundles) {
      setHtml(ctBundles, table([
        { label: "Bundle", render: (x) => cell(x.name, x.description) },
        { label: "Services", render: (x) => h`<span class="small">${(x.serviceIds || []).join(", ") || DASH}</span>` },
        { label: "Price", align: "right", render: (x) => h`<span class="num">${inr(x.pricePaise)}</span>` },
        { label: "Badge", render: (x) => x.badgeText ? h`<span class="badge plain">${x.badgeText}</span>` : DASH },
        { label: "Status", render: (x) => x.isActive ? h`<span class="badge" data-tone="ok">Live</span>` : h`<span class="badge">Inactive</span>` },
        { label: "", align: "right", render: (x) => btn(x.isActive ? "Deactivate" : "Activate", "bundleToggle", [String(x._id), !x.isActive, x.name], { size: "sm", perm: "catalogue:write" }) },
      ], this.bundles, { empty: stateEmpty("No bundles configured", "") }));
    }
  },
};

function serviceCreate() {
  const catOptions = [
    ["cleaning", "Cleaning"],
    ["electrical", "Electrical"],
    ["plumbing", "Plumbing"],
    ["appliance", "Appliance Repair"],
    ["painting", "Painting"],
    ["carpentry", "Carpentry"],
    ["pest-control", "Pest Control"],
    ["general", "General Maintenance"],
  ];
  openDialog({
    title: "Add New Service",
    submitLabel: "Create Service",
    tone: "primary",
    wide: "x-wide",
    tabs: [
      { id: "general", label: "1. General Information" },
      { id: "pricing", label: "2. Pricing & Units" },
      { id: "lifecycle", label: "3. Status & Visibility" },
    ],
    body: h`
      <div class="tab-panel is-active" data-tab="general">
        <div class="form-grid">
          ${field("Service name", inputEl("name", "", { required: true, placeholder: "e.g. Deep Home Cleaning" }), "Customer-facing service title", true)}
          ${field("Unique identifier (slug)", inputEl("slug", "", { required: true, placeholder: "e.g. deep-home-cleaning" }), "URL-safe lowercase identifier, cannot be changed later")}
          ${field("Category", selectField("categoryId", "cleaning", catOptions))}
          ${field("Badge Emoji", inputEl("badgeEmoji", "✨", { placeholder: "e.g. 🧹, ⚡, 🔧" }))}
          ${field("Duration (minutes)", inputEl("durationMinutes", "60", { type: "number", min: 15, step: 15 }), "Estimated service completion time")}
          ${field("Scope / summary", inputEl("scope", "", { placeholder: "e.g. Complete sanitization of 2-3 BHK flats" }), "One-line summary displayed on listings", true)}
          ${field("Detailed description", h`<textarea class="textarea" name="description" maxlength="1500" placeholder="Describe inclusions, service guarantees, and fulfillment process…"></textarea>`, "", true)}
        </div>
      </div>
      <div class="tab-panel" data-tab="pricing" hidden>
        <div class="form-grid">
          ${field("Pricing model", selectField("pricingModel", "FIXED_TASK", [
            ["FIXED_TASK", "Fixed price per task"],
            ["HOURLY", "Hourly rate"],
            ["QUANTITY_UNIT", "Per-unit quantity"],
            ["HYBRID", "Base fee + add-on units"],
          ]))}
          ${field("Unit label", inputEl("unitLabel", "service", { placeholder: "e.g. task, hour, room, appliance" }), "Displayed as per <unit>")}
          ${field("Base starting price (₹)", inputEl("basePrice", "499.00", { placeholder: "499.00" }), "Displayed starting price in customer app")}
        </div>
        <p class="small muted mt-3">Individual task option prices and add-ons can be customized in the service options drawer once created.</p>
      </div>
      <div class="tab-panel" data-tab="lifecycle" hidden>
        <div class="form-grid">
          ${field("Operational status", selectField("operationalStatus", "DRAFT", [
            ["DRAFT", "Draft — Under configuration, not bookable"],
            ["ACTIVE", "Active — Operationally ready for fulfillment"],
            ["PAUSED", "Paused — Temporarily halted"],
            ["UNAVAILABLE", "Unavailable — Out of worker capacity"],
          ]))}
          <div class="span-2">
            ${checkField("isActive", false, "Customer Visibility", "When checked, this service appears in category listings in the customer mobile app.")}
          </div>
          <div class="span-2">
            ${checkField("isDraftOnly", true, "Coming Soon / Draft-only mode", "When checked, customers see 'Coming Soon' and cannot proceed to checkout.")}
          </div>
        </div>
      </div>
    `,
    onSubmit: async (v) => {
      if (!v.name || !v.name.trim()) throw invalid("Service name is required.");
      const slug = (v.slug || "").trim().toLowerCase();
      if (!slug || !/^[a-z0-9-]+$/.test(slug)) throw invalid("Slug must contain only lowercase letters, numbers, and hyphens.");
      const durationMinutes = intField(v.durationMinutes || 60, "Duration in minutes", { min: 1, max: 1440 });
      const basePricePaise = rupeesToPaise(v.basePrice || "0", "Base price");

      await POST("/v1/admin/services", {
        name: v.name.trim(),
        slug,
        categoryId: v.categoryId || "general",
        badgeEmoji: v.badgeEmoji || "",
        scope: v.scope || "",
        durationMinutes,
        description: v.description || "",
        pricingModel: v.pricingModel || "FIXED_TASK",
        unitLabel: v.unitLabel || "task",
        basePricePaise,
        operationalStatus: v.operationalStatus || "DRAFT",
        isActive: Boolean(v.isActive),
        isDraftOnly: Boolean(v.isDraftOnly),
      });

      toast(`Service "${v.name}" created successfully.`);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

function serviceEdit(slug) {
  const s = VIEWS.catalogue.services.find((x) => x.slug === slug);
  if (!s) return;

  const catOptions = [
    ["cleaning", "Cleaning"],
    ["electrical", "Electrical"],
    ["plumbing", "Plumbing"],
    ["appliance", "Appliance Repair"],
    ["painting", "Painting"],
    ["carpentry", "Carpentry"],
    ["pest-control", "Pest Control"],
    ["general", "General Maintenance"],
  ];
  if (s.categoryId && !catOptions.some(([val]) => val === s.categoryId)) {
    catOptions.unshift([s.categoryId, label(s.categoryId)]);
  }

  const isLive = Boolean(s.isActive && !s.isDraftOnly);
  const opStatus = s.operationalStatus || (s.isRetired ? "RETIRED" : isLive ? "ACTIVE" : "DRAFT");

  openDialog({
    title: `Configure ${s.name}`,
    submitLabel: "Save",
    wide: "x-wide",
    tabs: [
      { id: "general", label: "1. Details & Scope" },
      { id: "pricing", label: "2. Pricing Model" },
      { id: "lifecycle", label: "3. Status & Visibility" },
      { id: "options", label: "4. Options & Logistics" },
    ],
    body: h`
      <div class="tab-panel is-active" data-tab="general">
        <div class="form-grid">
          ${field("Service name", inputEl("name", s.name, { required: true }), "Customer-facing title", true)}
          ${s.categoryId !== undefined ? field("Category", selectField("categoryId", s.categoryId || "cleaning", catOptions)) : ""}
          ${s.badgeEmoji !== undefined ? field("Badge Emoji", inputEl("badgeEmoji", s.badgeEmoji || "✨", { placeholder: "e.g. 🧹, ⚡, 🔧" })) : ""}
          ${s.durationMinutes !== undefined ? field("Duration (minutes)", inputEl("durationMinutes", String(s.durationMinutes || 60), { type: "number", min: 15, step: 15 }), "Estimated fulfillment time") : ""}
          ${field("Scope", inputEl("scope", s.scope || ""), "Short line shown under the service name", true)}
          ${field("Description", h`<textarea class="textarea" name="description" maxlength="1500">${s.description || ""}</textarea>`, "", true)}
        </div>
      </div>
      <div class="tab-panel" data-tab="pricing" hidden>
        <div class="form-grid">
          ${field("Pricing model", selectField("pricingModel", s.pricingModel || "FIXED_TASK", [
            ["FIXED_TASK", "Fixed price per task"],
            ["HOURLY", "Hourly rate"],
            ["QUANTITY_UNIT", "Per-unit quantity"],
            ["HYBRID", "Base fee + add-on units"],
          ]))}
          ${field("Unit label", inputEl("unitLabel", s.unitLabel || "", { placeholder: "task, hour, garment" }))}
        </div>
      </div>
      <div class="tab-panel" data-tab="lifecycle" hidden>
        <div class="form-grid">
          <div class="span-2">
            ${checkField("live", isLive, "Live and bookable", "Turn off to show the service as coming soon without accepting bookings.")}
          </div>
          ${s.operationalStatus !== undefined ? field("Operational status", selectField("operationalStatus", opStatus, [
            ["DRAFT", "Draft — Under setup, not bookable"],
            ["ACTIVE", "Active — Live and accepting customer bookings"],
            ["PAUSED", "Paused — Temporarily halted"],
            ["UNAVAILABLE", "Unavailable — Out of capacity"],
            ["RETIRED", "Retired — Discontinued, historical retention only"],
          ]), "Lifecycle status controls dispatch and operations", true) : ""}
        </div>
      </div>
      <div class="tab-panel" data-tab="options" hidden>
        <p class="small muted">This service currently has <strong>${num((s.taskOptions || []).length)}</strong> task option(s) and <strong>${num((s.addOns || []).length)}</strong> add-on(s).</p>
        <div class="mt-3">
          ${btn("Open Options & Add-ons Manager", "serviceOptionsDrawer", [s.slug], { tone: "primary", icon: "layers" })}
        </div>
      </div>
    `,
    onSubmit: async (v) => {
      if (!v.name) throw invalid("Service name is required.");
      const live = Boolean(v.live);
      const payload = {
        name: v.name,
        pricingModel: v.pricingModel,
        unitLabel: v.unitLabel,
        scope: v.scope,
        description: v.description,
        isActive: live,
        isDraftOnly: !live,
      };
      if (s.categoryId !== undefined && v.categoryId && v.categoryId !== s.categoryId) payload.categoryId = v.categoryId;
      if (s.badgeEmoji !== undefined && v.badgeEmoji && v.badgeEmoji !== s.badgeEmoji) payload.badgeEmoji = v.badgeEmoji;
      if (s.durationMinutes !== undefined && v.durationMinutes && Number(v.durationMinutes) !== s.durationMinutes) payload.durationMinutes = intField(v.durationMinutes, "Duration in minutes");
      if (s.operationalStatus !== undefined && v.operationalStatus && v.operationalStatus !== s.operationalStatus) payload.operationalStatus = v.operationalStatus;

      await PUT(`/v1/admin/services/${enc(slug)}`, payload);
      toast(`Saved ${v.name}.`);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

function serviceDuplicateDialog(slug, name) {
  openDialog({
    title: `Duplicate ${name}`,
    submitLabel: "Duplicate Service",
    body: h`
      <div class="form-grid">
        ${field("Source service", h`<input class="input" value="${name} (${slug})" disabled>`, "", true)}
        ${field("New service name", inputEl("newName", `${name} (Copy)`, { required: true }), "", true)}
        ${field("New unique slug", inputEl("newSlug", `${slug}-copy`, { required: true }), "Must be lowercase alphanumeric and dashes", true)}
      </div>
      <p class="small muted mt-2">All task options and add-on structures will be duplicated into a new DRAFT service.</p>
    `,
    onSubmit: async (v) => {
      if (!v.newName || !v.newName.trim()) throw invalid("New service name is required.");
      const newSlug = (v.newSlug || "").trim().toLowerCase();
      if (!newSlug || !/^[a-z0-9-]+$/.test(newSlug)) throw invalid("New slug must contain only lowercase letters, numbers, and hyphens.");

      await POST(`/v1/admin/services/${enc(slug)}/duplicate`, {
        newName: v.newName.trim(),
        newSlug,
      });

      toast(`Duplicated "${name}" to "${v.newName}".`);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

async function serviceRetireDialog(slug, name) {
  let impact = { activeBookingsCount: 0, historicalBookingsCount: 0, hasActiveBookings: false };
  try {
    const res = await GET(`/v1/admin/services/${enc(slug)}/impact`);
    if (res && res.data) impact = res.data;
  } catch {
    // If endpoint is not reachable, fallback gracefully
  }

  const activeCount = impact.activeBookingsCount ?? impact.activeBookings ?? 0;
  const histCount = impact.historicalBookingsCount ?? impact.totalBookings ?? 0;

  openDialog({
    title: `Retire Service · ${name}`,
    submitLabel: "Confirm Retirement",
    tone: "bad",
    body: h`
      <div>
        ${activeCount > 0
          ? notice("alert", `${activeCount} Active Booking${activeCount > 1 ? "s" : ""} In Progress`, `Retiring this service will withdraw it from new customer quotes and discoverability. ${histCount} historical booking record${histCount === 1 ? "" : "s"} will be permanently preserved. Ongoing and dispatch bookings will continue normally.`)
          : notice("info", "Safe Service Retirement", `No active bookings in progress. ${histCount} historical booking record${histCount === 1 ? "" : "s"} will be permanently preserved.`)}
        <p class="small muted mt-3">Soft-retirement ensures existing invoices, customer history, and worker payouts are never orphaned or deleted.</p>
        <div class="field mt-3">
          <label class="label" for="dlg-retire-reason">Retirement reason <span class="required">*</span></label>
          <textarea class="textarea" id="dlg-retire-reason" name="reason" maxlength="300" placeholder="e.g. Replaced by bundle, provider discontinued, seasonality" required></textarea>
          <span class="hint">Recorded in the administrative audit log.</span>
        </div>
      </div>
    `,
    onSubmit: async (v) => {
      if (!v.reason || !v.reason.trim()) throw invalid("Retirement reason is required.");
      await POST(`/v1/admin/services/${enc(slug)}/retire`, { reason: v.reason.trim() });
      toast(`Retired "${name}". Historical records preserved.`);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

function serviceRestore(slug, name) {
  confirmAction({
    title: `Restore ${name}`,
    message: `Restore retired service "${name}" back to Draft status? It will appear in the catalogue and can be configured before publishing.`,
    confirmLabel: "Restore to Draft",
    tone: "primary",
    onConfirm: async () => {
      await POST(`/v1/admin/services/${enc(slug)}/restore`, {});
      toast(`Restored "${name}" to Draft.`);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

async function serviceSetStatus(slug, status) {
  await POST(`/v1/admin/services/${enc(slug)}/status`, { status, operationalStatus: status });
  toast(`Service status set to ${label(status)}.`);
  load(VIEWS.catalogue, { silent: true });
}

async function serviceToggleVisibility(slug, isVisible) {
  await POST(`/v1/admin/services/${enc(slug)}/visibility`, { isVisible });
  toast(`Customer visibility ${isVisible ? "enabled" : "disabled"}.`);
  load(VIEWS.catalogue, { silent: true });
}

async function serviceOptionsDrawer(slug) {
  const token = openDrawer("Task Options & Add-ons", `Loading ${slug}…`, stateLoading(4));
  try {
    const res = await GET(`/v1/admin/services`);
    const services = res.data || [];
    const svc = services.find((x) => x.slug === slug);
    if (!svc) {
      updateDrawer(token, stateEmpty("Service not found", ""));
      return;
    }

    const options = svc.taskOptions || [];
    const addons = svc.addOns || [];

    const bodyFrag = h`
      <div class="drawer-section">
        <div class="card-head">
          <div>
            <h3 class="card-title">Task Options</h3>
            <p class="card-sub">Selectable scope variants during customer booking</p>
          </div>
          ${btn("Add Option", "serviceAddOptionDialog", [slug], { size: "sm", tone: "primary", icon: "plus", perm: "catalogue:write" })}
        </div>
        ${table([
          { label: "Option", render: (o) => cell(o.name || o.label, o.description || "") },
          { label: "Duration", render: (o) => isNum(o.durationMinutes) ? `${o.durationMinutes} min` : "60 min" },
          { label: "Price", align: "right", render: (o) => h`<span class="num">${inr(o.unitPaise)}</span>` },
          { label: "", align: "right", render: (o) => btn("Remove", "serviceDeleteOption", [slug, String(o._id), o.name || o.label || "option"], { size: "sm", tone: "bad", perm: "catalogue:write" }) },
        ], options, { empty: stateEmpty("No task options", "Add at least one option so customers can select a scope.") })}
      </div>

      <div class="drawer-section mt-4">
        <div class="card-head">
          <div>
            <h3 class="card-title">Add-ons</h3>
            <p class="card-sub">Optional accessories or extra services</p>
          </div>
          ${btn("Add Add-on", "serviceAddAddonDialog", [slug], { size: "sm", tone: "primary", icon: "plus", perm: "catalogue:write" })}
        </div>
        ${table([
          { label: "Add-on", render: (a) => cell(a.name || a.label, a.description || "") },
          { label: "Price", align: "right", render: (a) => h`<span class="num">${inr(a.unitPaise)}</span>` },
          { label: "", align: "right", render: (a) => btn("Remove", "serviceDeleteAddon", [slug, String(a._id), a.name || a.label || "add-on"], { size: "sm", tone: "bad", perm: "catalogue:write" }) },
        ], addons, { empty: stateEmpty("No add-ons configured", "Add optional services like cleaning supplies or express delivery.") })}
      </div>
    `;

    const footFrag = h`<div class="btns right">${btn("Configure service details", "serviceEdit", [slug], { size: "sm" })}</div>`;

    updateDrawer(token, bodyFrag, footFrag, `${svc.name} (${svc.slug})`);
  } catch (err) {
    updateDrawer(token, stateError(err));
  }
}

function serviceAddOptionDialog(slug) {
  openDialog({
    title: "Add Task Option",
    submitLabel: "Add Option",
    body: h`
      <div class="form-grid">
        ${field("Option name", inputEl("name", "", { required: true, placeholder: "e.g. Standard 2 BHK Cleaning" }), "", true)}
        ${field("Price (₹)", inputEl("price", "299.00", { required: true, placeholder: "299.00" }))}
        ${field("Duration (minutes)", inputEl("durationMinutes", "60", { type: "number", min: 15, step: 15 }), "Estimated duration")}
        ${field("Description", inputEl("description", "", { placeholder: "e.g. Living room, 2 bedrooms, kitchen, 2 bathrooms" }), "", true)}
      </div>
    `,
    onSubmit: async (v) => {
      if (!v.name || !v.name.trim()) throw invalid("Option name is required.");
      const unitPaise = rupeesToPaise(v.price, "Price", { allowZero: false });
      const durationMinutes = intField(v.durationMinutes || 60, "Duration in minutes", { min: 1, max: 1440 });

      await POST(`/v1/admin/services/${enc(slug)}/options`, {
        name: v.name.trim(),
        description: v.description || "",
        unitPaise,
        durationMinutes,
      });

      toast(`Added task option "${v.name}".`);
      serviceOptionsDrawer(slug);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

function serviceDeleteOption(slug, optionId, name) {
  confirmAction({
    title: `Remove task option`,
    message: `Remove "${name}"? If bookings reference this option, it will be deactivated rather than deleted to protect historical records.`,
    confirmLabel: "Remove",
    tone: "bad",
    onConfirm: async () => {
      await DEL(`/v1/admin/services/${enc(slug)}/options/${enc(optionId)}`);
      toast(`Option "${name}" removed.`);
      serviceOptionsDrawer(slug);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

function serviceAddAddonDialog(slug) {
  openDialog({
    title: "Add Add-on",
    submitLabel: "Add Add-on",
    body: h`
      <div class="form-grid">
        ${field("Add-on name", inputEl("name", "", { required: true, placeholder: "e.g. Eco-friendly cleaning products" }), "", true)}
        ${field("Price (₹)", inputEl("price", "99.00", { required: true, placeholder: "99.00" }))}
        ${field("Description", inputEl("description", "", { placeholder: "e.g. Chemical-free herbal disinfectants" }), "", true)}
      </div>
    `,
    onSubmit: async (v) => {
      if (!v.name || !v.name.trim()) throw invalid("Add-on name is required.");
      const unitPaise = rupeesToPaise(v.price, "Price", { allowZero: false });

      await POST(`/v1/admin/services/${enc(slug)}/addons`, {
        name: v.name.trim(),
        description: v.description || "",
        unitPaise,
      });

      toast(`Added add-on "${v.name}".`);
      serviceOptionsDrawer(slug);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

function serviceDeleteAddon(slug, addonId, name) {
  confirmAction({
    title: `Remove add-on`,
    message: `Remove "${name}"? If bookings reference this add-on, it will be deactivated rather than deleted to protect historical records.`,
    confirmLabel: "Remove",
    tone: "bad",
    onConfirm: async () => {
      await DEL(`/v1/admin/services/${enc(slug)}/addons/${enc(addonId)}`);
      toast(`Add-on "${name}" removed.`);
      serviceOptionsDrawer(slug);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

function bundleToggle(id, isActive, name) {
  confirmAction({
    title: `${isActive ? "Activate" : "Deactivate"} bundle`,
    message: `${isActive ? "Show" : "Hide"} “${name}” in the customer app.`,
    confirmLabel: isActive ? "Activate" : "Deactivate",
    onConfirm: async () => {
      await PUT(`/v1/admin/bundles/${enc(id)}`, { isActive });
      toast(`${name} ${isActive ? "activated" : "deactivated"}.`);
      load(VIEWS.catalogue, { silent: true });
    },
  });
}

/* Pricing & availability ------------------------------------------------------ */
VIEWS.pricing = {
  services: [],
  slug: null,
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Set task-option and add-on prices. Amounts are stored as integer paise and apply to new quotes.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="card" id="pr-card">${stateLoading(5)}</div>
      ${notice("info", "Availability slots are generated by the booking engine.", "There is no admin API for editing availability yet, so it is not editable here.")}</div>`);
  },
  showError: viewErrorHandler(["pr-card"]),
  async load({ seq }) {
    const s = await GET("/v1/admin/services");
    if (!current(seq)) return;
    this.services = s.data || [];
    if (!this.slug || !this.services.find((x) => x.slug === this.slug)) this.slug = this.services[0] ? this.services[0].slug : null;
    this.render();
  },
  render() {
    const svc = this.services.find((x) => x.slug === this.slug);
    if (!svc) { setHtml(document.getElementById("pr-card"), stateEmpty("No services", "")); return; }
    const editable = can("catalogue:write");
    const priceInput = (kind, o) => h`<input class="input num right" name="${kind}:${String(o._id)}" value="${isNum(o.unitPaise) ? (Number(o.unitPaise) / 100).toFixed(2) : ""}" inputmode="decimal" aria-label="Price for ${o.name || o.label || "option"}"${editable ? "" : raw(" disabled")}>`;
    setHtml(document.getElementById("pr-card"), h`
      <div class="card-head"><div><h2 class="card-title">Prices · ${svc.name}</h2><p class="card-sub">Pricing model: ${label(svc.pricingModel)}${svc.unitLabel ? ` · per ${svc.unitLabel}` : ""}</p></div>
        <div class="page-actions">${selectEl("pricingService", this.slug, this.services.map((x) => [x.slug, x.name]), "Service")}</div></div>
      <form data-submit-action="pricingSave" novalidate>
        ${table([
          { label: "Task option", render: (o) => cell(o.name || o.label, o.description || "") },
          { label: "Duration", render: (o) => isNum(o.durationMinutes) ? `${o.durationMinutes} min` : DASH },
          { label: "Price (₹)", align: "right", render: (o) => priceInput("opt", o) },
        ], svc.taskOptions || [], { empty: stateEmpty("No task options", "") })}
        <div class="card-head"><h2 class="card-title">Add-ons</h2></div>
        ${table([
          { label: "Add-on", render: (o) => cell(o.name || o.label, o.description || "") },
          { label: "Price (₹)", align: "right", render: (o) => priceInput("add", o) },
        ], svc.addOns || [], { empty: stateEmpty("No add-ons", "") })}
        <div class="drawer-foot">${editable ? h`<button class="btn btn-primary" type="submit">Save prices</button>` : h`<span class="small muted">Requires permission: catalogue:write</span>`}</div>
      </form>`);
  },
};
async function pricingSave(form) {
  if (form.dataset.busy === "true") return;
  const svc = VIEWS.pricing.services.find((x) => x.slug === VIEWS.pricing.slug);
  if (!svc) return;
  const original = new Map([...(svc.taskOptions || []).map((o) => ["opt:" + o._id, o]), ...(svc.addOns || []).map((o) => ["add:" + o._id, o])]);
  const options = [];
  const addOns = [];
  try {
    for (const input of form.querySelectorAll("input[name]")) {
      const o = original.get(input.name);
      if (!o) continue;
      const paise = rupeesToPaise(input.value, o.name || "Price");
      if (paise === o.unitPaise) continue;
      (input.name.startsWith("opt:") ? options : addOns).push({ id: String(o._id), unitPaise: paise });
    }
  } catch (err) { toastError(err); return; }
  if (!options.length && !addOns.length) { toast("No price changes to save.", "info"); return; }
  form.dataset.busy = "true";
  const submit = form.querySelector("button[type=submit]");
  if (submit) { submit.classList.add("is-busy"); submit.disabled = true; }
  try {
    await PUT(`/v1/admin/services/${enc(svc.slug)}/pricing`, { options, addOns });
    toast(`Saved ${options.length + addOns.length} price change(s) for ${svc.name}.`);
    await load(VIEWS.pricing, { silent: true });
  } catch (err) { toastError(err, "Prices not saved"); }
  finally { form.dataset.busy = "false"; if (submit) { submit.classList.remove("is-busy"); submit.disabled = false; } }
}

/* Plans & subscriptions -------------------------------------------------------- */
VIEWS.plans = {
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Multi-visit plans and customer subscriptions.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span>${btn("Create plan", "planCreate", [], { tone: "primary", perm: "subscriptions:write" })}</div></div>
      <div class="card">${cardHead("Service plans", "")}<div id="pl-plans">${stateLoading(4)}</div></div>
      <div class="card">${cardHead("Customer subscriptions", "")}<div id="pl-subs">${stateLoading(3)}</div></div></div>`);
  },
  showError: viewErrorHandler(["pl-plans", "pl-subs"]),
  async load({ seq }) {
    const [p, s] = await Promise.all([GET("/v1/admin/plans"), GET("/v1/admin/subscriptions")]);
    if (!current(seq)) return;
    setHtml(document.getElementById("pl-plans"), table([
      { label: "Plan", render: (x) => cell(x.name, x.description) },
      { label: "Service", render: (x) => h`<span class="mono small">${x.serviceId}</span>` },
      { label: "Frequency", render: (x) => label(x.billingFrequency) },
      { label: "Visits", align: "right", render: (x) => num(x.totalVisits) },
      { label: "Visit length", align: "right", render: (x) => isNum(x.visitDurationMinutes) ? `${x.visitDurationMinutes} min` : DASH },
      { label: "Price", align: "right", render: (x) => h`<span class="num strong">${inr(x.pricePaise)}</span>` },
      { label: "Savings", align: "right", render: (x) => isNum(x.savingsPercent) ? `${x.savingsPercent}%` : DASH },
      { label: "Status", render: (x) => x.isActive ? h`<span class="badge" data-tone="ok">Active</span>` : h`<span class="badge">Disabled</span>` },
    ], p.data || [], { empty: stateEmpty("No plans", "") }));
    setHtml(document.getElementById("pl-subs"), table([
      { label: "Subscription", render: (x) => cell(x.subscriptionId || String(x._id), "", true) },
      { label: "Customer", render: (x) => h`<span class="mono small">${x.userId}</span>` },
      { label: "Plan", render: (x) => x.planName || DASH },
      { label: "Period", render: (x) => `${x.startDate || DASH} → ${x.endDate || DASH}` },
      { label: "Slot", render: (x) => x.preferredSlot || DASH },
      { label: "Status", render: (x) => badge(x.status, "generic") },
    ], s.data || [], { empty: stateEmpty("No subscriptions yet", "") }));
  },
};
function planCreate() {
  openDialog({
    title: "Create a service plan",
    submitLabel: "Create plan",
    body: h`<div class="form-grid">${field("Plan name", inputEl("name", "", { required: true }), "", true)}
      ${field("Service ID", inputEl("serviceId", "", { placeholder: "e.g. general-housekeeping" }))}
      ${field("Billing frequency", selectField("billingFrequency", "MONTHLY", [["DAILY", "Daily"], ["WEEKLY", "Weekly"], ["MONTHLY", "Monthly"], ["QUARTERLY", "Quarterly"]]))}
      ${field("Total visits", inputEl("totalVisits", "", { type: "number", min: 1 }))}
      ${field("Visit length (minutes)", inputEl("visitDurationMinutes", "60", { type: "number", min: 15 }))}
      ${field("Price (₹)", inputEl("price", "", { placeholder: "e.g. 2999" }))}
      ${field("Description", h`<textarea class="textarea" name="description" maxlength="500"></textarea>`, "", true)}
      <div class="span-2">${checkField("isActive", true, "Active", "Available for purchase")}</div></div>`,
    onSubmit: async (v) => {
      if (!v.name || !v.serviceId) throw invalid("Plan name and service ID are required.");
      const body = { name: v.name, serviceId: v.serviceId, billingFrequency: v.billingFrequency, totalVisits: intField(v.totalVisits, "Total visits", { min: 1, max: 365 }), visitDurationMinutes: intField(v.visitDurationMinutes, "Visit length", { min: 15, max: 600 }), pricePaise: rupeesToPaise(v.price, "Price", { allowZero: false }), description: v.description, isActive: v.isActive };
      await POST("/v1/admin/plans", body);
      toast(`Created plan ${v.name}.`);
      load(VIEWS.plans, { silent: true });
    },
  });
}

/* Service areas --------------------------------------------------------------- */
VIEWS.areas = {
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Where ZoAssist accepts bookings. State and region switches apply to every area inside them.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span>${btn("Add service area", "areaCreate", [], { tone: "primary", perm: "service_areas:write" })}</div></div>
      <div class="grid-3" id="ar-states">${stateLoading(2)}</div>
      <div class="card">${cardHead("Service areas", "")}<div id="ar-areas">${stateLoading(5)}</div></div></div>`);
  },
  showError: viewErrorHandler(["ar-states", "ar-areas"]),
  async load({ seq }) {
    const [st, ar] = await Promise.all([GET("/v1/admin/service-areas/states"), GET("/v1/admin/service-areas")]);
    if (!current(seq)) return;
    const states = st.data || [];
    setHtml(document.getElementById("ar-states"), states.length ? states.map((s) => h`<div class="card">
      ${cardHead(s.state, `${num((s.regions || []).length)} region(s)`, btn(s.stateActive ? "Live" : "Disabled", "areaStateToggle", [s.state, !s.stateActive], { size: "sm", tone: s.stateActive ? "primary" : "", perm: "service_areas:write", title: s.stateActive ? "Disable this state" : "Enable this state" }))}
      <div class="card-body"><div class="lines">${(s.regions || []).map((r) => h`<div class="line"><span>${r.region} <span class="muted small">· ${num(r.areaCount)} area(s)</span></span>${btn(r.regionActive ? "Live" : "Disabled", "areaRegionToggle", [r.region, !r.regionActive], { size: "sm", tone: r.regionActive ? "primary" : "", perm: "service_areas:write" })}</div>`)}</div></div></div>`) : stateEmpty("No states configured", "Add a service area to begin."));
    setHtml(document.getElementById("ar-areas"), table([
      { label: "Area", render: (a) => cell(a.displayName, a.cityId) },
      { label: "State / region", render: (a) => cell(a.state || DASH, a.region || "") },
      { label: "Market", render: (a) => a.isActive ? h`<span class="badge" data-tone="ok">Active</span>` : h`<span class="badge">Coming soon</span>` },
      { label: "Bookings", render: (a) => a.isPaused ? h`<span class="badge" data-tone="warn">Paused</span>` : h`<span class="badge" data-tone="ok">Open</span>` },
      { label: "Coverage", render: (a) => (a.localities || []).length ? `${num(a.localities.length)} localities` : "Bounding box" },
      { label: "", align: "right", render: (a) => h`<div class="row-actions">${btn(a.isActive ? "Disable" : "Enable", "areaUpdate", [a.cityId, "isActive", !a.isActive], { size: "sm", perm: "service_areas:write" })}${btn(a.isPaused ? "Resume" : "Pause", "areaUpdate", [a.cityId, "isPaused", !a.isPaused], { size: "sm", perm: "service_areas:write" })}${btn("Delete", "areaDelete", [a.cityId, a.displayName], { size: "sm", tone: "danger", perm: "service_areas:write" })}</div>` },
    ], ar.data || [], { empty: stateEmpty("No service areas", "") }));
  },
};
function areaStateToggle(state, active) {
  confirmAction({ title: `${active ? "Enable" : "Disable"} ${state}`, message: `${active ? "Allow" : "Stop"} bookings in every area of ${state}.`, confirmLabel: active ? "Enable" : "Disable", tone: active ? "primary" : "danger",
    onConfirm: async () => { await PATCH(`/v1/admin/service-areas/state/${enc(state)}`, { active }); toast(`${state} ${active ? "enabled" : "disabled"}.`); load(VIEWS.areas, { silent: true }); } });
}
function areaRegionToggle(region, active) {
  confirmAction({ title: `${active ? "Enable" : "Disable"} ${region}`, message: `${active ? "Allow" : "Stop"} bookings in every area of ${region}.`, confirmLabel: active ? "Enable" : "Disable", tone: active ? "primary" : "danger",
    onConfirm: async () => { await PATCH(`/v1/admin/service-areas/region/${enc(region)}`, { active }); toast(`${region} ${active ? "enabled" : "disabled"}.`); load(VIEWS.areas, { silent: true }); } });
}
async function areaUpdate(cityId, fieldName, value) {
  try {
    await PUT(`/v1/admin/service-areas/${enc(cityId)}`, { [fieldName]: value });
    toast(`${cityId}: ${fieldName === "isActive" ? (value ? "market active" : "set to coming soon") : (value ? "bookings paused" : "bookings resumed")}.`);
  } catch (err) { toastError(err, "Area not updated"); }
  load(VIEWS.areas, { silent: true });
}
function areaDelete(cityId, name) {
  confirmAction({ title: `Delete ${name}`, message: `Permanently remove the service area ${cityId}. Customers in it will see the area as unserviceable.`, confirmLabel: "Delete", tone: "danger",
    onConfirm: async () => { await DEL(`/v1/admin/service-areas/${enc(cityId)}`); toast(`Deleted ${name}.`); load(VIEWS.areas, { silent: true }); } });
}
function areaCreate() {
  openDialog({
    title: "Add a service area",
    submitLabel: "Create area",
    body: h`<div class="form-grid">${field("State", inputEl("state", "", { placeholder: "Uttar Pradesh" }))}${field("Region", inputEl("region", "", { placeholder: "Delhi NCR" }))}
      ${field("Display name", inputEl("displayName", "", { placeholder: "Greater Noida" }))}${field("City ID", inputEl("cityId", "", { placeholder: "greater-noida" }), "Lowercase letters, numbers and hyphens")}
      ${field("South-west latitude", inputEl("swLat", "", { type: "number", step: "any" }))}${field("South-west longitude", inputEl("swLng", "", { type: "number", step: "any" }))}
      ${field("North-east latitude", inputEl("neLat", "", { type: "number", step: "any" }))}${field("North-east longitude", inputEl("neLng", "", { type: "number", step: "any" }))}
      <div class="span-2">${checkField("isActive", true, "Enable immediately", "Accept bookings as soon as the area is created")}</div></div>`,
    onSubmit: async (v) => {
      if (!v.state || !v.region || !v.displayName || !v.cityId) throw invalid("State, region, name and city ID are required.");
      if (!/^[a-z0-9-]{2,60}$/.test(v.cityId)) throw invalid("City ID may only contain lowercase letters, numbers and hyphens.");
      const box = { swLat: Number(v.swLat), swLng: Number(v.swLng), neLat: Number(v.neLat), neLng: Number(v.neLng) };
      if ([v.swLat, v.swLng, v.neLat, v.neLng].some((x) => x === "") || Object.values(box).some((n) => !Number.isFinite(n))) throw invalid("All four bounding-box coordinates are required.");
      if (box.swLat >= box.neLat || box.swLng >= box.neLng) throw invalid("The south-west corner must be south and west of the north-east corner.");
      if (Math.abs(box.swLat) > 90 || Math.abs(box.neLat) > 90 || Math.abs(box.swLng) > 180 || Math.abs(box.neLng) > 180) throw invalid("Coordinates are out of range.");
      await POST("/v1/admin/service-areas", { state: v.state, region: v.region, displayName: v.displayName, cityId: v.cityId, isActive: v.isActive, isPaused: false, boundingBox: box });
      toast(`Created ${v.displayName}.`);
      load(VIEWS.areas, { silent: true });
    },
  });
}

/* Payments & finance -------------------------------------------------------- */
VIEWS.finance = {
  pollMs: 60000,
  state: { payStatus: "ALL", payPage: 1, payoutStatus: "ALL", payoutPage: 1 },
  mount(el) {
    const s = this.state;
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Every figure is computed by the server from payment, booking and payout records, in integer paise. Waived bookings are never counted as paid, and a refund request is not a completed refund. Hover a figure's record count for its definition.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="kpi-section"><h2>Customer money</h2><div class="kpis" id="fn-customer">${kpiSkeletons(8)}</div></div>
      <div class="kpi-section"><h2>Workers & platform</h2><div id="fn-worker-note"></div><div class="kpis" id="fn-worker">${kpiSkeletons(5)}</div></div>
      <div class="card">${cardHead("Payment ledger", "Gateway payment records", seg("payFilter", s.payStatus, [["ALL", "All"], ["CAPTURED", "Captured"], ["ORDER_CREATED", "Pending"], ["FAILED", "Failed"], ["REFUNDED", "Refunded"]]))}<div id="fn-payments">${stateLoading(5)}</div></div>
      <div class="card">${cardHead("Specialist payouts", "Same earnings formula the worker app shows. A payout counts as settled only after a bank UTR is recorded.", h`${seg("payoutFilter", s.payoutStatus, [["ALL", "All"], ["PENDING", "Pending"], ["PROCESSING", "Processing"], ["PAID", "Settled"], ["FAILED", "Failed"]])}${btn("Generate payouts", "payoutGenerate", [], { tone: "primary", perm: "finance:payout" })}`)}<div id="fn-payouts">${stateLoading(4)}</div></div></div>`);
  },
  showError: viewErrorHandler(["fn-customer", "fn-worker", "fn-payments", "fn-payouts"]),
  async load({ seq }) {
    const s = this.state;
    const limit = 25;
    const [sum, pays, pos] = await Promise.all([
      GET("/v1/admin/finance/summary"),
      GET("/v1/admin/payments" + qs({ status: s.payStatus, limit, skip: (s.payPage - 1) * limit })),
      GET("/v1/admin/payouts" + qs({ status: s.payoutStatus, limit, skip: (s.payoutPage - 1) * limit })),
    ]);
    if (!current(seq)) return;
    const c = (sum.data || {}).categories || {};
    const defs = (sum.data || {}).definitions || {};
    const k = (key, title, tone) => { const v = c[key] || { paise: null, count: null }; return kpi(title, inr(v.paise), h`<span title="${defs[key] || ""}">${num(v.count)} record(s)</span>`, { tone }); };
    setHtml(document.getElementById("fn-customer"), [
      k("grossBookingValue", "Gross booking value"), k("paymentsCaptured", "Payments captured", "ok"), k("netCollected", "Net collected", "ok"),
      k("pendingPayment", "Pending payment", "warn"), k("waived", "Waived (not paid)"), k("passCovered", "Pass covered"),
      k("refundsRequested", "Refunds requested", "warn"), k("refundsCompleted", "Refunds completed"),
    ]);
    const commission = (c.platformCommission || {}).paise;
    const workerNote = document.getElementById("fn-worker-note");
    if (workerNote) setHtml(workerNote, isNum(commission) && commission < 0
      ? notice("bad", `Worker earnings exceed completed booking value by ${inr(-commission)}.`, "Earnings use the pre-discount subtotal plus incentives, while booking value is after discounts and waivers. Review the earnings policy for discounted and waived jobs.")
      : "");
    setHtml(document.getElementById("fn-worker"), [
      k("completedServiceValue", "Completed service value"), k("workerEarnings", "Worker earnings"), k("platformCommission", "Platform commission", isNum((c.platformCommission || {}).paise) && c.platformCommission.paise < 0 ? "bad" : "brand"),
      k("payoutsSettled", "Payouts settled", "ok"), k("outstandingPayouts", "Outstanding payouts", "warn"),
    ]);
    const flaggedHere = (pays.data || []).filter(paymentNeedsTriage).length;
    setHtml(document.getElementById("fn-payments"), h`${flaggedHere ? h`<div class="card-body">${notice("bad", `${num(flaggedHere)} payment(s) on this page are flagged for reconciliation triage.`, "The server could not bind these captures cleanly (for example a possible double charge, or money received for a booking that is no longer payable). Check the gateway dashboard, then refund or reconcile from the booking.")}</div>` : ""}${table([
      { label: "Booking", render: (p) => cell(p.bookingId, fmtDateTime(p.createdAt), true) },
      { label: "Customer", render: (p) => h`<span class="mono small">${p.customerUid}</span>` },
      { label: "Gateway IDs", render: (p) => h`<div class="mono small">${p.providerPaymentId || p.gatewayPaymentId || DASH}</div><div class="cell-sub mono">${p.providerOrderId || ""}</div>` },
      { label: "Status", render: (p) => h`${badge(p.status, "payment")}${triageBadge(p)}` },
      { label: "Refund", render: (p) => p.refundStatus && p.refundStatus !== "NONE" ? badge(p.refundStatus, "refund") : h`<span class="small muted">${DASH}</span>` },
      { label: "Amount", align: "right", render: (p) => h`<span class="num strong">${inr2(p.amountPaise)}</span>` },
      { label: "", align: "right", render: (p) => p.status === "CAPTURED" && !["PROCESSING", "COMPLETED"].includes(p.refundStatus) ? btn("Refund", "bookingRefund", [p.bookingId, p.amountPaise], { size: "sm", tone: "danger", perm: "finance:refund" }) : "" },
    ], pays.data || [], { rowAction: canView("bookings") ? "openBooking" : null, rowArg: (p) => p.bookingId, empty: stateEmpty("No payments for this filter", "") })}${pager({ page: s.payPage, limit, total: pays.total || 0 }, "payPage")}`);
    setHtml(document.getElementById("fn-payouts"), h`${table([
      { label: "Payout", render: (p) => cell(p.payoutId, `${fmtDate(p.periodStart)} – ${fmtDate(p.periodEnd)}`, true) },
      { label: "Specialist", render: (p) => cell(p.partnerName || p.partnerUid, p.partnerUid) },
      { label: "Jobs", align: "right", render: (p) => num(p.completedJobsCount ?? (p.bookingIds || []).length) },
      { label: "Base", align: "right", render: (p) => h`<span class="num">${inr2(p.grossEarningsPaise)}</span>` },
      { label: "Incentives", align: "right", render: (p) => h`<span class="num">${inr2(p.incentivesPaise)}</span>` },
      { label: "TDS", align: "right", render: (p) => h`<span class="num">−${inr2(p.deductionsPaise)}</span>` },
      { label: "Net", align: "right", render: (p) => h`<span class="num strong">${inr2(p.netPayoutPaise)}</span>` },
      { label: "Bank", render: (p) => p.bankAccountMasked ? h`<span class="mono small">${p.bankAccountMasked}</span><div class="cell-sub mono">${p.ifscCode || ""}</div>` : h`<span class="badge" data-tone="warn">No bank on file</span>` },
      { label: "Status", render: (p) => h`${badge(p.status, "payout")}${p.utr ? h`<div class="cell-sub mono">UTR ${p.utr}</div>` : ""}` },
      { label: "", align: "right", render: (p) => p.status === "PENDING" || p.status === "PROCESSING" ? btn("Record UTR", "payoutSettle", [p.payoutId, p.partnerName || p.partnerUid, p.netPayoutPaise, p.bankAccountMasked || ""], { size: "sm", perm: "finance:payout" }) : (p.paidAt ? h`<span class="small muted">${fmtDate(p.paidAt)}</span>` : "") },
    ], pos.data || [], { empty: stateEmpty("No payouts for this filter", "Generate payouts once jobs are completed.") })}${pager({ page: s.payoutPage, limit, total: pos.total || 0 }, "payoutPage")}`);
  },
};
function payoutGenerate() {
  confirmAction({
    title: "Generate payouts",
    message: "Create pending payout records for every completed job that has not been paid out yet, grouped by specialist. Running it again does not duplicate payouts.",
    confirmLabel: "Generate",
    onConfirm: async () => {
      const r = await POST("/v1/admin/payouts/generate");
      const d = r.data || {};
      toast(d.generatedCount ? `Generated ${num(d.generatedCount)} payout(s) totalling ${inr2(d.totalNetPaise)}.` : (d.message || "No new payouts to generate."), d.generatedCount ? "ok" : "info");
      load(VIEWS.finance, { silent: true });
    },
  });
}
function payoutSettle(payoutId, partner, netPaise, bank) {
  openDialog({
    title: `Settle payout ${payoutId}`,
    submitLabel: "Record settlement",
    body: h`${kv([["Specialist", partner], ["Amount", inr2(netPaise)], ["Destination", bank || "No bank account on file"]])}
      ${field("Bank UTR reference", inputEl("utr", "", { placeholder: "UTR from your banking portal", required: true }), "Record the UTR only after the bank confirms the transfer.")}`,
    onSubmit: async (v) => {
      if (!/^[A-Za-z0-9-]{6,64}$/.test(v.utr || "")) throw invalid("Enter the UTR exactly as shown by the bank (6–64 letters, digits or hyphens).");
      await POST(`/v1/admin/payouts/${enc(payoutId)}/settle`, { utr: v.utr });
      toast(`Payout ${payoutId} settled.`);
      load(VIEWS.finance, { silent: true });
    },
  });
}

/* Refunds & reconciliation --------------------------------------------------- */
VIEWS.refunds = {
  state: { refundStatus: "ANY", page: 1 },
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Refund lifecycle: a request moves a payment to <strong>processing</strong>; only a gateway-confirmed (or simulated test-mode) refund becomes <strong>completed</strong>.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="kpis" id="rf-kpis">${kpiSkeletons(4)}</div>
      <div class="card">${cardHead("Refund records", "Payments with any refund activity", seg("refundFilter", this.state.refundStatus, [["ANY", "All refunds"], ["PROCESSING", "Processing"], ["REQUESTED", "Requested"], ["COMPLETED", "Completed"], ["FAILED", "Failed"]]))}<div id="rf-table">${stateLoading(5)}</div></div></div>`);
  },
  showError: viewErrorHandler(["rf-kpis", "rf-table"]),
  async load({ seq }) {
    const limit = 25;
    const [sum, list] = await Promise.all([GET("/v1/admin/finance/summary"), GET("/v1/admin/payments" + qs({ refundStatus: this.state.refundStatus, limit, skip: (this.state.page - 1) * limit }))]);
    if (!current(seq)) return;
    const c = (sum.data || {}).categories || {};
    const v = (x) => x || { paise: null, count: null };
    setHtml(document.getElementById("rf-kpis"), [
      kpi("Refunds requested", inr(v(c.refundsRequested).paise), `${num(v(c.refundsRequested).count)} awaiting gateway confirmation`, { tone: v(c.refundsRequested).count ? "warn" : "" }),
      kpi("Refunds completed", inr(v(c.refundsCompleted).paise), `${num(v(c.refundsCompleted).count)} payment(s)`),
      kpi("Payments captured", inr(v(c.paymentsCaptured).paise), `${num(v(c.paymentsCaptured).count)} payment(s)`),
      kpi("Net collected", inr(v(c.netCollected).paise), "Captured minus completed refunds", { tone: "ok" }),
    ]);
    setHtml(document.getElementById("rf-table"), h`${table([
      { label: "Booking", render: (p) => cell(p.bookingId, `Paid ${fmtDateTime(p.createdAt)}`, true) },
      { label: "Payment", render: (p) => h`${badge(p.status, "payment")}${triageBadge(p)}` },
      { label: "Refund", render: (p) => badge(p.refundStatus, "refund") },
      { label: "Refund ID", render: (p) => h`<span class="mono small">${p.refundId || DASH}</span>${p.refundId && /^rfnd_sim_/.test(p.refundId) ? h`<div class="cell-sub">Simulated (test mode)</div>` : ""}` },
      { label: "Reason", render: (p) => h`<span class="small">${p.refundReason || DASH}</span>` },
      { label: "Refunded", render: (p) => h`<span class="small muted">${p.refundedAt ? fmtDateTime(p.refundedAt) : "Not yet"}</span>` },
      { label: "Amount", align: "right", render: (p) => h`<span class="num strong">${inr2(p.refundAmountPaise || p.amountPaise)}</span>` },
    ], list.data || [], { rowAction: can("dispatch:read") ? "openBooking" : null, rowArg: (p) => p.bookingId, empty: stateEmpty("No refunds for this filter", "") })}${pager({ page: this.state.page, limit, total: list.total || 0 }, "refundPage")}`);
  },
};

/* Coupons & promotions ------------------------------------------------------- */
VIEWS.promotions = {
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Server-validated discount codes with anti-abuse rules, and the device designations they rely on.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span>${btn("Create coupon", "couponCreate", [], { tone: "primary", perm: "promotions:write" })}</div></div>
      <div class="card">${cardHead("Coupons", "")}<div id="pm-coupons">${stateLoading(4)}</div></div>
      <div class="card">${cardHead("Designated promotional devices", "Which device may redeem device-bound offers for an account or household")}<div id="pm-elig">${stateLoading(3)}</div></div></div>`);
  },
  showError: viewErrorHandler(["pm-coupons", "pm-elig"]),
  async load({ seq }) {
    const [c, e] = await Promise.all([GET("/v1/admin/coupons"), GET("/v1/admin/promotional-eligibility")]);
    if (!current(seq)) return;
    setHtml(document.getElementById("pm-coupons"), table([
      { label: "Code", render: (x) => h`<div class="cell-main mono">${x.code}</div><div class="cell-sub">${x.description}</div>` },
      { label: "Discount", render: (x) => x.discountType === "PERCENTAGE" ? h`${num(x.discountValue)}%${isNum(x.maxDiscountPaise) ? h`<div class="cell-sub">up to ${inr(x.maxDiscountPaise)}</div>` : ""}` : h`${inr(x.discountValue)} off` },
      { label: "Min basket", align: "right", render: (x) => x.minOrderPaise ? inr(x.minOrderPaise) : DASH },
      { label: "Rules", render: (x) => h`<span class="small">${x.firstTimeUserOnly ? "First order only · " : ""}${num(x.perUserLimit || 1)}/user · ${num(x.perDeviceLimit || 1)}/device${x.requiresDesignatedDevice ? " · designated device" : ""}</span>` },
      { label: "Redeemed", align: "right", render: (x) => h`<span class="num">${num(x.currentRedemptionCount || 0)}${isNum(x.totalMaxRedemptions) ? ` / ${num(x.totalMaxRedemptions)}` : ""}</span>` },
      { label: "Expires", render: (x) => h`<span class="small">${x.expiresAt ? fmtDate(x.expiresAt) : "No expiry"}</span>` },
      { label: "Status", render: (x) => x.isActive ? h`<span class="badge" data-tone="ok">Active</span>` : h`<span class="badge">Disabled</span>` },
      { label: "", align: "right", render: (x) => h`<div class="row-actions">${btn("Redemptions", "couponRedemptions", [String(x._id), x.code], { size: "sm" })}${btn(x.isActive ? "Disable" : "Enable", "couponToggle", [String(x._id), x.code, !x.isActive], { size: "sm", perm: "promotions:write" })}</div>` },
    ], c.data || [], { empty: stateEmpty("No coupons yet", "Create one to run a promotion.") }));
    setHtml(document.getElementById("pm-elig"), table([
      { label: "Scope", render: (x) => cell(label(x.scope), x.scopeId) },
      { label: "Campaign", render: (x) => x.campaignId || "All campaigns" },
      { label: "Designated device", render: (x) => h`<span class="mono small">${x.designatedDeviceId}</span>` },
      { label: "Policy", render: (x) => h`<span class="small">${label(x.policy)}</span>` },
      { label: "Assigned", render: (x) => h`<span class="small muted">${fmtDate(x.assignedAt)}</span>` },
      { label: "Reassigned", align: "right", render: (x) => num(x.reassignmentCount) },
      { label: "Status", render: (x) => badge(x.status, "generic") },
      { label: "", align: "right", render: (x) => btn("Reassign", "deviceReassign", [x.scope, x.scopeId, x.campaignId || ""], { size: "sm", perm: "promotions:write" }) },
    ], e.data || [], { empty: stateEmpty("No designated devices", "Device-bound offers create these records on first use.") }));
  },
};
function couponToggle(id, code, active) {
  confirmAction({ title: `${active ? "Enable" : "Disable"} ${code}`, message: active ? "Customers will be able to apply this code again." : "Customers will no longer be able to apply this code.", confirmLabel: active ? "Enable" : "Disable", tone: active ? "primary" : "danger",
    onConfirm: async () => { await PUT(`/v1/admin/coupons/${enc(id)}/toggle-active`); toast(`${code} ${active ? "enabled" : "disabled"}.`); load(VIEWS.promotions, { silent: true }); } });
}
async function couponRedemptions(id, code) {
  const token = openDrawer(`Redemptions · ${code}`, "Loading…");
  try {
    const r = await GET(`/v1/admin/coupons/${enc(id)}/redemptions`);
    const rows = (r.data && r.data.redemptions) || [];
    updateDrawer(token, table([
      { label: "Booking", render: (x) => cell(x.bookingId, fmtDateTime(x.redeemedAt), true) },
      { label: "Customer", render: (x) => h`<div class="mono small">${x.userId}</div><div class="cell-sub">${x.phone || ""}</div>` },
      { label: "Device / IP", render: (x) => h`<div class="mono small">${x.deviceId || DASH}</div><div class="cell-sub mono">${x.ipAddress || ""}</div>` },
      { label: "Saved", align: "right", render: (x) => h`<span class="num">${inr(x.discountPaise)}</span>` },
      { label: "Status", render: (x) => badge(x.status, "generic") },
    ], rows, { empty: stateEmpty("No redemptions yet", "") }), null, `${num(rows.length)} redemption(s)`);
  } catch (err) { updateDrawer(token, stateError(err), null, ""); }
}
function couponCreate() {
  const in30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  openDialog({
    title: "Create a coupon",
    submitLabel: "Publish coupon",
    wide: true,
    body: h`<div class="form-grid">
      ${field("Code", inputEl("code", "", { placeholder: "e.g. WELCOME50", required: true }), "2–20 characters; stored in upper case")}
      ${field("Discount type", selectField("discountType", "PERCENTAGE", [["PERCENTAGE", "Percentage"], ["FIXED_AMOUNT", "Fixed amount (₹)"]]))}
      ${field("Description", inputEl("description", "", { placeholder: "Shown to customers", required: true }), "", true)}
      ${field("Discount value", inputEl("value", "", { placeholder: "50 (percent) or 100 (₹)" }))}
      ${field("Maximum discount (₹)", inputEl("cap", "", { placeholder: "Optional, for percentage codes" }))}
      ${field("Minimum basket (₹)", inputEl("min", "0"))}
      ${field("Expiry date", inputEl("expiry", in30, { type: "date" }), "Expires at 23:59 IST")}
      ${field("Total redemptions cap", inputEl("totalCap", "", { placeholder: "Blank = unlimited" }))}
      ${field("Per user", inputEl("perUser", "1", { type: "number", min: 1 }))}
      ${field("Per device", inputEl("perDevice", "1", { type: "number", min: 1 }))}
      ${field("Per phone", inputEl("perPhone", "1", { type: "number", min: 1 }))}
      <div class="span-2">${checkField("firstTime", false, "First order only", "No prior bookings on the account, phone or device")}</div>
      <div class="span-2">${checkField("designated", false, "Designated promotional device required", "Only one eligible device per scope may redeem")}</div>
      ${field("Eligibility scope", selectField("scope", "ACCOUNT", [["ACCOUNT", "Customer account"], ["HOUSEHOLD", "Household"], ["CAMPAIGN", "Campaign"]]))}
      ${field("Device selection", selectField("policy", "FIRST_ELIGIBLE_DEVICE", [["FIRST_ELIGIBLE_DEVICE", "First eligible device"], ["ACTIVITY_BASED", "Activity based"]]))}
      <div class="span-2">${checkField("allowReassign", false, "Allow customers to request device reassignment")}</div>
      ${field("Reassignment cooldown (days)", inputEl("cooldown", "30", { type: "number", min: 0 }))}
      ${field("Maximum reassignments", inputEl("maxReassign", "2", { type: "number", min: 0 }))}</div>`,
    onSubmit: async (v) => {
      const code = String(v.code || "").toUpperCase();
      if (!/^[A-Z0-9_-]{2,20}$/.test(code)) throw invalid("Code must be 2–20 letters, digits, hyphens or underscores.");
      if (!v.description) throw invalid("Description is required.");
      const pct = v.discountType === "PERCENTAGE";
      const discountValue = pct ? intField(v.value, "Discount percentage", { min: 1, max: 100 }) : rupeesToPaise(v.value, "Discount amount", { allowZero: false });
      const body = {
        code, description: v.description, discountType: v.discountType, discountValue,
        maxDiscountPaise: v.cap ? rupeesToPaise(v.cap, "Maximum discount", { allowZero: false }) : null,
        minOrderPaise: rupeesToPaise(v.min || "0", "Minimum basket"),
        totalMaxRedemptions: intField(v.totalCap, "Total redemptions cap", { min: 1, optional: true }),
        perUserLimit: intField(v.perUser, "Per-user limit", { min: 1, max: 1000 }),
        perDeviceLimit: intField(v.perDevice, "Per-device limit", { min: 1, max: 1000 }),
        perPhoneLimit: intField(v.perPhone, "Per-phone limit", { min: 1, max: 1000 }),
        firstTimeUserOnly: v.firstTime, requiresDesignatedDevice: v.designated, eligibilityScope: v.scope, deviceSelectionPolicy: v.policy,
        allowDeviceReassignment: v.allowReassign,
        reassignmentCooldownDays: intField(v.cooldown, "Cooldown", { min: 0, max: 365 }),
        maxDeviceReassignments: intField(v.maxReassign, "Maximum reassignments", { min: 0, max: 50 }),
        expiresAt: v.expiry ? new Date(v.expiry + "T23:59:59+05:30").toISOString() : undefined,
        isActive: true,
      };
      await POST("/v1/admin/coupons", body);
      toast(`Published ${code}.`);
      load(VIEWS.promotions, { silent: true });
    },
  });
}
function deviceReassign(scope, scopeId, campaignId) {
  openDialog({
    title: "Reassign designated device",
    submitLabel: "Reassign",
    body: h`${kv([["Scope", label(scope)], ["Scope ID", h`<span class="mono">${scopeId}</span>`], ["Campaign", campaignId || "All campaigns"]])}
      ${field("New device ID", inputEl("targetDeviceId", "", { placeholder: "DEV-…", required: true }))}
      ${field("Audit reason", h`<textarea class="textarea" name="reason" maxlength="300" placeholder="e.g. Verified customer phone replacement"></textarea>`)}`,
    onSubmit: async (v) => {
      if (!v.targetDeviceId) throw invalid("Device ID is required.");
      if (!v.reason) throw invalid("An audit reason is required.");
      await POST("/v1/admin/promotional-eligibility/reassign", { scope, scopeId, campaignId: campaignId || undefined, targetDeviceId: v.targetDeviceId, reason: v.reason });
      toast("Designated device reassigned.");
      load(VIEWS.promotions, { silent: true });
    },
  });
}

/* Banners & content ---------------------------------------------------------- */
VIEWS.banners = {
  rows: [],
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Home-screen merchandising. Banners are matched by title: saving an existing title updates it.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span>${btn("New banner", "bannerEdit", [""], { tone: "primary", perm: "promotions:write" })}</div></div>
      <div class="card">${cardHead("Banners", "Artwork is not embedded here; open the image link to check it.")}<div id="bn-table">${stateLoading(3)}</div></div></div>`);
  },
  showError: viewErrorHandler(["bn-table"]),
  async load({ seq }) {
    const r = await GET("/v1/admin/banners");
    if (!current(seq)) return;
    this.rows = r.data || [];
    const host = (u) => { try { return new URL(u).host; } catch { return DASH; } };
    setHtml(document.getElementById("bn-table"), table([
      { label: "Banner", render: (b) => cell(b.title, b.subtitle) },
      { label: "Tag", render: (b) => b.tagText ? h`<span class="badge plain">${b.tagText}</span>` : DASH },
      { label: "Action", render: (b) => h`<span class="small">${label(b.actionType)}${b.targetId ? h` → <span class="mono">${b.targetId}</span>` : ""}</span>` },
      { label: "Image", render: (b) => b.imageUrl ? h`<a href="${raw(safeUrl(b.imageUrl))}" target="_blank" rel="noopener noreferrer">${host(b.imageUrl)} ${icon("external", "icon icon-sm")}</a>` : DASH },
      { label: "Order", align: "right", render: (b) => num(b.sortOrder) },
      { label: "Status", render: (b) => b.isActive ? h`<span class="badge" data-tone="ok">Active</span>` : h`<span class="badge">Draft</span>` },
      { label: "", align: "right", render: (b) => btn("Edit", "bannerEdit", [b.title], { size: "sm", perm: "promotions:write" }) },
    ], this.rows, { empty: stateEmpty("No banners", "") }));
  },
};
function bannerEdit(title) {
  const b = VIEWS.banners.rows.find((x) => x.title === title) || {};
  openDialog({
    title: title ? "Edit banner" : "New banner",
    submitLabel: "Save banner",
    body: h`<div class="form-grid">${field("Title", inputEl("title", b.title || "", { required: true }), title ? "Changing the title creates a new banner" : "", true)}
      ${field("Subtitle", inputEl("subtitle", b.subtitle || ""), "", true)}
      ${field("Image URL (https)", inputEl("imageUrl", b.imageUrl || "", { placeholder: "https://…" }), "", true)}
      ${field("Tag", inputEl("tagText", b.tagText || "OFFER"))}${field("Button text", inputEl("ctaText", b.ctaText || "Book Now"))}
      ${field("Action type", selectField("actionType", b.actionType || "SERVICE", [["SERVICE", "Open service"], ["CATEGORY", "Open category"], ["BUNDLE", "Open bundle"], ["URL", "Open URL"]]))}
      ${field("Target ID", inputEl("targetId", b.targetId || ""), "Service slug, category, bundle or URL")}
      <div class="span-2">${checkField("isActive", b.isActive !== false, "Active")}</div></div>`,
    onSubmit: async (v) => {
      if (!v.title) throw invalid("Title is required.");
      if (!/^https:\/\/[^\s"'<>]+$/i.test(v.imageUrl || "")) throw invalid("Image URL must start with https://");
      await POST("/v1/admin/banners", { title: v.title, subtitle: v.subtitle, imageUrl: v.imageUrl, tagText: v.tagText, ctaText: v.ctaText, actionType: v.actionType, targetId: v.targetId || null, isActive: v.isActive });
      toast(`Saved banner “${v.title}”.`);
      load(VIEWS.banners, { silent: true });
    },
  });
}

/* Settings (TSK-PAYMENT-WORKER-UX-001 P4) ------------------------------------------
 * Operator configuration from a closed, server-validated registry. Every change is
 * reviewed in a diff, version-checked against concurrent edits, and audited. */
const SETTINGS_GROUP_COPY = {
  Operations: "What customers see across the app.",
  Bookings: "How bookings and checkout behave.",
  Support: "How customers can reach you.",
  Notifications: "Customer push and in-app messages. Leave a field empty to keep the built-in text.",
};
function settingValueLabel(s, v) {
  if (s.type === "boolean") return v ? "On" : "Off";
  if (v === "" || v === null || v === undefined) return s.type === "template" ? "Built-in text" : "Empty";
  return String(v);
}
function settingControl(s, writable) {
  const ro = writable ? "" : raw(" disabled");
  if (s.type === "boolean") {
    return h`<label class="check"><input type="checkbox" name="${s.key}"${s.value ? raw(" checked") : ""}${ro}><span class="strong">${s.value ? "On" : "Off"} now</span></label>`;
  }
  if (s.type === "enum") {
    return h`<select class="select" name="${s.key}"${ro}>${(s.options || []).map((o) => h`<option value="${o}"${o === s.value ? raw(" selected") : ""}>${label(o)}</option>`)}</select>`;
  }
  if (s.type === "integer") {
    return h`<input class="input" type="number" name="${s.key}" value="${s.value}" min="${s.min ?? ""}" max="${s.max ?? ""}" step="1" inputmode="numeric"${ro}>`;
  }
  const ph = s.type === "template" ? "Built-in text" : "";
  return h`<input class="input" type="text" name="${s.key}" value="${s.value ?? ""}" maxlength="${s.maxLength ?? 200}" placeholder="${ph}" autocomplete="off"${ro}>`;
}
VIEWS.settings = {
  rows: [],
  history: [],
  mount(el) {
    const writable = can("settings:write");
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Change how the marketplace behaves without a code change. Changes are checked, shown to you for review, and recorded in the audit log.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      ${writable ? "" : notice("info", "Read only.", "Your role can view settings but not change them.")}
      <form class="settings-form" id="st-form" data-submit-action="settingsSave" novalidate>
        <div id="st-groups">${stateLoading(6)}</div>
        ${writable ? h`<div class="settings-savebar"><span class="small muted">Nothing is saved until you review and apply.</span><button class="btn btn-primary" type="submit">${icon("check", "icon icon-sm")}<span>Review changes</span></button></div>` : ""}
      </form>
      <div class="card">${cardHead("Recent changes", "Who changed what, and when.")}<div id="st-history">${stateLoading(3)}</div></div></div>`);
  },
  showError: viewErrorHandler(["st-groups", "st-history"]),
  async load({ seq }) {
    const [s, hist] = await Promise.all([GET("/v1/admin/settings"), GET("/v1/admin/settings/history?limit=15")]);
    if (!current(seq)) return;
    this.rows = s.data || [];
    this.history = hist.data || [];
    this.render();
  },
  render() {
    const writable = can("settings:write");
    const groups = ["Operations", "Bookings", "Support", "Notifications"];
    setHtml(document.getElementById("st-groups"), h`${groups.map((g) => {
      const items = this.rows.filter((r) => r.group === g);
      if (!items.length) return "";
      return h`<section class="card settings-group">${cardHead(g, SETTINGS_GROUP_COPY[g] || "")}<div class="settings-list">${items.map((it) => h`<div class="setting-row">
          <div class="setting-text"><div class="strong">${it.label}</div><p class="small muted">${it.description}</p>
            <p class="tiny muted">Used by: ${it.consumer}${it.placeholders ? h` · Placeholders: <span class="mono">${it.placeholders.map((p) => `{${p}}`).join(" ")}</span>` : ""}${it.isDefault ? "" : h` · <span class="badge" data-tone="info">Changed</span>`}</p></div>
          <div class="setting-control">${settingControl(it, writable)}</div></div>`)}</div></section>`;
    })}`);
    const lbl = (key) => (this.rows.find((r) => r.key === key) || { label: key }).label;
    const def = (key) => this.rows.find((r) => r.key === key) || { type: "string" };
    setHtml(document.getElementById("st-history"), table([
      { label: "Setting", render: (r) => cell(lbl(r.key), r.reason ? `Reason: ${r.reason}` : "") },
      { label: "Change", render: (r) => h`<span class="small"><span class="muted">${settingValueLabel(def(r.key), r.before)}</span> → <span class="strong">${settingValueLabel(def(r.key), r.after)}</span></span>` },
      { label: "By", render: (r) => cell(r.adminEmail || r.adminUid) },
      { label: "When", render: (r) => cell(fmtDateTime(r.at), relTime(r.at)) },
    ], this.history, { empty: stateEmpty("No changes yet", "Changes you apply appear here.") }));
  },
};
function settingsSave(form) {
  if (!can("settings:write")) { toast("Your role cannot change settings.", "bad"); return; }
  const view = VIEWS.settings;
  const fd = new FormData(form);
  const changes = {};
  const expectedVersions = {};
  for (const s of view.rows) {
    let v;
    if (s.type === "boolean") v = fd.has(s.key);
    else if (s.type === "integer") {
      const rawValue = String(fd.get(s.key) ?? "").trim();
      if (!/^\d+$/.test(rawValue) || Number(rawValue) < (s.min ?? 0) || Number(rawValue) > (s.max ?? 1e9)) {
        toast(`${s.label} must be a whole number between ${s.min} and ${s.max}.`, "bad");
        return;
      }
      v = Number(rawValue);
    } else v = String(fd.get(s.key) ?? "").replace(/\s+/g, " ").trim();
    if (v !== s.value) {
      changes[s.key] = v;
      expectedVersions[s.key] = s.version;
    }
  }
  const keys = Object.keys(changes);
  if (!keys.length) { toast("Nothing to save: no setting was changed.", "info"); return; }
  openDialog({
    title: `Apply ${keys.length} change${keys.length > 1 ? "s" : ""}?`,
    submitLabel: "Apply changes",
    body: h`<p>These take effect for everyone within a few seconds.</p>
      <ul class="diff-list">${keys.map((k) => {
        const s = view.rows.find((r) => r.key === k);
        return h`<li><span class="strong">${s.label}</span><span class="small"><span class="muted">${settingValueLabel(s, s.value)}</span> → <span class="strong">${settingValueLabel(s, changes[k])}</span></span></li>`;
      })}</ul>
      <div class="field"><label for="dlg-reason">Reason (optional, saved in the audit log)</label><textarea class="textarea" id="dlg-reason" name="reason" maxlength="300" placeholder="e.g. Heavy rain in Greater Noida"></textarea></div>`,
    onSubmit: async (v) => {
      try {
        await PUT("/v1/admin/settings", { changes, expectedVersions, ...(v.reason ? { reason: v.reason } : {}) });
      } catch (err) {
        if (err && err.status === 422 && err.body && err.body.fields) throw invalid(Object.values(err.body.fields)[0]);
        if (err && err.status === 409) throw invalid("Someone else changed these settings since you opened the page. Close this, refresh, and try again.");
        throw err;
      }
      toast(`Applied ${keys.length} setting change${keys.length > 1 ? "s" : ""}.`);
      load(VIEWS.settings, { silent: true });
    },
  });
}

/* Device sessions & security -------------------------------------------------- */
VIEWS.security = {
  state: { status: "ALL" },
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Customer device sessions. Revoking a session signs that device out on its next request.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="kpis" id="sc-kpis">${kpiSkeletons(2)}</div>
      <div class="card">${cardHead("Sessions", "", seg("sessionFilter", this.state.status, [["ALL", "All"], ["ACTIVE", "Active"], ["REVOKED", "Revoked or expired"]]))}<div id="sc-table">${stateLoading(5)}</div></div></div>`);
  },
  showError: viewErrorHandler(["sc-kpis", "sc-table"]),
  async load({ seq }) {
    const r = await GET("/v1/admin/sessions" + qs({ status: this.state.status }));
    if (!current(seq)) return;
    const d = r.data || {};
    const rows = d.sessions || [];
    setHtml(document.getElementById("sc-kpis"), [kpi("Active sessions", num(d.totalActive), "All customers"), kpi("Listed", num(rows.length), label(this.state.status === "ALL" ? "All sessions" : this.state.status))]);
    setHtml(document.getElementById("sc-table"), table([
      { label: "Customer", render: (s) => cell(s.phone || "Phone not recorded", s.userId) },
      { label: "Device", render: (s) => h`<div class="cell-main">${s.deviceModel || "Unknown device"}</div><div class="cell-sub">${label(s.platform)}${s.appVersion ? ` · v${s.appVersion}` : ""}</div>` },
      { label: "Device ID", render: (s) => h`<span class="mono small">${s.deviceId}</span>` },
      { label: "Network", render: (s) => h`<div class="mono small">${s.ipAddress || DASH}</div><div class="cell-sub truncate" title="${s.userAgent || ""}">${s.userAgent || ""}</div>` },
      { label: "Last active", render: (s) => h`<span class="small muted" title="${fmtDateTime(s.lastActiveAt)} IST">${relTime(s.lastActiveAt)}</span>` },
      { label: "Status", render: (s) => s.isActive ? h`<span class="badge" data-tone="ok">Active</span>` : h`<span class="badge">Revoked</span>${s.revocationReason ? h`<div class="cell-sub">${s.revocationReason}</div>` : ""}` },
      { label: "", align: "right", render: (s) => s.isActive ? btn("Revoke", "revokeSession", [s.sessionId], { size: "sm", tone: "danger", perm: "support:write" }) : "" },
    ], rows, { empty: stateEmpty("No sessions for this filter", "") }));
  },
};
function revokeSession(sessionId) {
  confirmAction({ title: "Revoke session", message: "The device is signed out on its next request.", confirmLabel: "Revoke", tone: "danger",
    onConfirm: async () => { await POST(`/v1/admin/sessions/${enc(sessionId)}/revoke`); toast("Session revoked."); if (router.view === VIEWS.security) load(VIEWS.security, { silent: true }); } });
}
function revokeAllSessions(uid) {
  confirmAction({ title: "Revoke all sessions", message: `Sign customer ${uid} out on every device.`, confirmLabel: "Revoke all", tone: "danger",
    onConfirm: async () => { await POST(`/v1/admin/users/${enc(uid)}/sessions/revoke-all`); toast("All sessions revoked."); openCustomer(uid); } });
}

/* Audit logs ----------------------------------------------------------------- */
const AUDIT_ACTIONS = ["SERVICE_UPDATED", "SERVICE_PRICING_UPDATED", "SERVICE_AREA_CREATED", "SERVICE_AREA_UPDATED", "SERVICE_AREA_DELETED", "SERVICE_AREA_STATE_TOGGLED", "SERVICE_AREA_REGION_TOGGLED", "BUNDLE_UPDATED", "COUPON_UPSERTED", "COUPON_TOGGLED", "PLAN_UPSERTED", "BANNER_UPSERTED", "BOOKING_DISPATCHED", "BOOKING_STATUS_CHANGED", "DISPATCH_AUTO_ASSIGNED", "DISPATCH_UNASSIGNED", "PARTNER_UPSERTED", "PARTNER_STATUS_CHANGED", "PARTNER_DOCUMENT_VERIFIED", "PARTNER_DOCUMENT_REJECTED", "PARTNER_BANK_VERIFIED", "PARTNER_BANK_REJECTED", "SUPPORT_TICKET_UPDATED", "SESSION_FORCE_REVOKED", "USER_SESSIONS_REVOKED_ALL", "PROMOTIONAL_DEVICE_REASSIGNED", "PAYMENT_REFUNDED", "PAYOUT_GENERATED", "PAYOUT_SETTLED"];
VIEWS.audit = {
  state: { action: "ALL", page: 1 },
  rows: [],
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Every admin mutation recorded by the server, newest first. Select a row for the full before/after record.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div class="card"><div class="toolbar">${selectEl("auditAction", this.state.action, [["ALL", "All actions"], ...AUDIT_ACTIONS.map((a) => [a, label(a)])], "Action")}</div><div id="au-table">${stateLoading(6)}</div></div></div>`);
  },
  showError: viewErrorHandler(["au-table"]),
  async load({ seq }) {
    const r = await GET("/v1/admin/audit-logs" + qs({ action: this.state.action, page: this.state.page, limit: 50 }));
    if (!current(seq)) return;
    this.rows = r.data || [];
    const summary = (l) => {
      const parts = [];
      if (l.before && typeof l.before === "object" && l.before.status && l.after && l.after.status) parts.push(`${label(l.before.status)} → ${label(l.after.status)}`);
      if (l.before && l.before.verificationStatus && l.after && l.after.verificationStatus) parts.push(`${label(l.before.verificationStatus)} → ${label(l.after.verificationStatus)}`);
      const d = l.details || {};
      if (d.reason) parts.push(`Reason: ${d.reason}`);
      if (isNum(d.amountPaise)) parts.push(inr(d.amountPaise));
      if (d.refundStatus) parts.push(`Refund ${label(d.refundStatus).toLowerCase()}${d.simulated ? " (simulated)" : ""}`);
      if (isNum(d.generatedCount)) parts.push(`${d.generatedCount} payout(s)`);
      if (d.utr) parts.push(`UTR ${d.utr}`);
      return parts.join(" · ") || "Open for details";
    };
    setHtml(document.getElementById("au-table"), h`${table([
      { label: "When", render: (l) => h`<span class="small nowrap">${fmtDateTime(l.createdAt)}</span>` },
      { label: "Action", render: (l) => h`<span class="badge plain">${label(l.action)}</span>` },
      { label: "Entity", render: (l) => cell(label(l.entityType), l.entityId) },
      { label: "Actor", render: (l) => h`<span class="mono small">${l.adminEmail || l.adminUid}</span>` },
      { label: "Change", render: (l) => h`<span class="small">${summary(l)}</span>` },
    ], this.rows, { rowAction: "openAudit", rowArg: (l) => String(l._id), empty: stateEmpty("No audit events", "Admin actions appear here.") })}${pager(r.pagination, "auditPage")}`);
  },
};
function openAudit(id) {
  const l = VIEWS.audit.rows.find((x) => String(x._id) === id);
  if (!l) return;
  const pretty = (v) => v === null || v === undefined ? h`<p class="muted">${DASH}</p>` : h`<pre class="mono small">${JSON.stringify(v, null, 2)}</pre>`;
  openDrawer(label(l.action), `${fmtDateTime(l.createdAt)} IST`, h`${kv([["Entity", `${label(l.entityType)} · ${l.entityId}`], ["Actor", l.adminEmail || l.adminUid], ["IP", l.ip]])}
    ${section("Before", pretty(l.before))}${section("After", pretty(l.after))}${section("Details", pretty(l.details && Object.keys(l.details).length ? l.details : null))}`);
}

/* System health ---------------------------------------------------------------- */
VIEWS.system = {
  pollMs: 30000,
  mount(el) {
    setHtml(el, h`<div class="view"><div class="page-head"><div><p>Which environment this console is connected to and the health of its dependencies. No connection strings or keys are sent to the browser.</p></div><div class="page-actions"><span class="sync-note" data-sync-note>Loading…</span></div></div>
      <div id="sy-notices" class="alerts"></div><div class="grid-2" id="sy-cards">${stateLoading(6)}</div></div>`);
  },
  showError: viewErrorHandler(["sy-cards"]),
  async load({ seq }) {
    const [st, ready, me] = await Promise.all([
      GET("/v1/admin/system/status"),
      attempt(fetch("/v1/ready", { cache: "no-store" }).then((r) => r.json())),
      GET("/v1/admin/me/permissions"),
    ]);
    if (!current(seq)) return;
    const s = st.data || {};
    const db = s.database || {};
    const pay = s.payments || {};
    const perms = (me.data || me).permissions || [];
    const notices = [];
    if (s.testMode) notices.push(notice("info", "Test mode is on.", "Mock OTP bypass and simulated refunds are active; no real gateway refunds are executed."));
    if (db.hostClass === "atlas" || db.hostClass === "remote") notices.push(notice("warn", `Connected to a ${db.hostClass === "atlas" ? "MongoDB Atlas" : "remote"} database (${db.name}).`, "Changes made here are written to that database."));
    if (pay.mode === "live") notices.push(notice("bad", "Live payment keys are configured.", "Refunds issued here move real money."));
    if (!db.connected) notices.push(notice("bad", "Database is not connected.", "Data shown may be unavailable."));
    setHtml(document.getElementById("sy-notices"), notices);
    const up = isNum(s.uptimeSeconds) ? `${Math.floor(s.uptimeSeconds / 3600)} h ${Math.floor((s.uptimeSeconds % 3600) / 60)} min` : null;
    setHtml(document.getElementById("sy-cards"), [
      h`<div class="card">${cardHead("Environment", "")}<div class="card-body">${kv([["NODE_ENV", h`<span class="mono">${s.environment}</span>`], ["Test mode", s.testMode ? "On" : "Off"], ["Server time", `${fmtDateTime(s.serverTime)} IST`], ["Uptime", up]])}</div></div>`,
      h`<div class="card">${cardHead("Database", "")}<div class="card-body">${kv([["Database", h`<span class="mono">${db.name}</span>`], ["Host", label(db.hostClass)], ["Connection", db.connected ? h`<span class="badge" data-tone="ok">Connected</span>` : h`<span class="badge" data-tone="bad">Not connected</span>`], ["Ping", isNum(db.pingMs) ? `${db.pingMs} ms` : null], ["Readiness probe", ready.ok ? label(ready.data.status) : "Unreachable"]])}</div></div>`,
      h`<div class="card">${cardHead("Payments", "")}<div class="card-body">${kv([["Provider", label(pay.provider)], ["Mode", label(pay.mode)], ["Admin refunds", pay.refundsExecuteAgainstGateway ? "Executed against the gateway" : "Simulated (no gateway call)"]])}</div></div>`,
      h`<div class="card">${cardHead("Data freshness", "")}<div class="card-body">${kv([["Realtime channel", "None — the console polls the API"], ["Polling", "Overview 60 s · Bookings 30 s · Live 15 s · Finance 60 s · System 30 s · paused while this tab is hidden"], ["This view", sync.lastAt ? `Updated ${fmtTime(sync.lastAt)} IST` : "Loading"]])}</div></div>`,
      h`<div class="card">${cardHead("Your access", "Enforced by the server on every request")}<div class="card-body">${kv([["Admin", h`<span class="mono">${s.admin ? s.admin.uid : DASH}</span>`], ["Role", label(s.admin ? s.admin.role : "")], ["Permissions", h`${perms.map((p) => h`<span class="badge plain mono">${p}</span> `)}`]])}</div></div>`,
    ]);
  },
};

// ── 9. Shell: sign-in, identity, theme, navigation drawer ──────────────────
function showGate(message) {
  document.getElementById("app").hidden = true;
  document.getElementById("gate").hidden = false;
  const err = document.getElementById("gate-error");
  err.hidden = !message;
  err.textContent = message || "";
  const input = document.getElementById("gate-key");
  input.value = "";
  input.focus();
}
let authLostShown = false;
function onAuthLost() {
  if (authLostShown) return;
  authLostShown = true;
  poller.stop();
  closeOverlay();
  ssDel(KEY_STORAGE);
  session.key = null;
  session.permissions = new Set();
  showGate("Your admin key was rejected or has expired. Sign in again.");
}
async function bootstrap() {
  session.key = readAdminKey();
  if (!session.key) { showGate(""); return; }
  authLostShown = false;
  try {
    const me = await GET("/v1/admin/me/permissions");
    const d = me.data || me;
    session.uid = d.uid;
    session.role = d.role;
    session.permissions = new Set(d.permissions || []);
  } catch (err) {
    if (err.kind !== "auth") showGate(err.message);
    return;
  }
  document.getElementById("gate").hidden = true;
  document.getElementById("app").hidden = false;
  document.getElementById("identity-role").textContent = label(session.role);
  document.getElementById("identity-uid").textContent = session.uid || "";
  document.getElementById("identity-initials").textContent = String(session.role || "A").split("_").map((w) => w[0]).join("").slice(0, 2);
  health.start();
  safetyMonitor.start();
  mountRoute();
}
function signIn(form) {
  const key = (form.querySelector("#gate-key").value || "").trim();
  const err = document.getElementById("gate-error");
  if (key.length < 16) { err.hidden = false; err.textContent = "Enter the full admin API key."; return; }
  ssSet(KEY_STORAGE, key);
  ssDel(SIGNED_OUT);
  bootstrap();
}
function signOut() {
  ssDel(KEY_STORAGE);
  ssSet(SIGNED_OUT, "1");
  session.key = null;
  session.permissions = new Set();
  poller.stop();
  safetyMonitor.stopSiren();
  safetyMonitor.activeP0Count = 0;
  safetyMonitor.renderBeacon();
  closeOverlay();
  showGate("Signed out.");
}
function toggleTheme() {
  const rootEl = document.documentElement;
  const dark = rootEl.dataset.theme ? rootEl.dataset.theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  rootEl.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("zoassist_admin_theme", rootEl.dataset.theme); } catch {}
}
(function restoreTheme() {
  try { const t = localStorage.getItem("zoassist_admin_theme"); if (t === "light" || t === "dark") document.documentElement.dataset.theme = t; } catch {}
})();
function openNav() { document.getElementById("app").dataset.navOpen = "true"; document.getElementById("nav-scrim").hidden = false; }
function closeNav() { const app = document.getElementById("app"); if (app) app.dataset.navOpen = "false"; const s = document.getElementById("nav-scrim"); if (s) s.hidden = true; }

// ── 10. Event delegation & action allowlist ────────────────────────────────
function debounce(fn, ms) { let t = null; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
const reloadDebounced = debounce((view) => { if (router.view === view) load(view, { silent: false }); }, 300);
/** Updates view state; filter/page changes re-render the view, search input reloads data only. */
function setState(view, patch, debounced) {
  Object.assign(view.state, patch);
  if (router.view !== view) return;
  router.seq++;
  if (debounced) { reloadDebounced(view); return; }
  view.mount(document.getElementById("view"));
  load(view, { silent: false });
}

/* Global search (TSK-PAYMENT-WORKER-UX-001 P3) -----------------------------------
 * One box for bookings, customers and specialists. Server filters each group by role. */
const gsearch = { seq: 0, timer: null };
function gsearchBox() { return document.getElementById("gsearch-results"); }
function closeGlobalSearch() {
  const box = gsearchBox();
  if (!box) return;
  box.hidden = true;
  const input = document.getElementById("gsearch-input");
  if (input) input.setAttribute("aria-expanded", "false");
}
function globalSearchInput(el) {
  const q = el.value.trim().slice(0, 60);
  clearTimeout(gsearch.timer);
  const mySeq = ++gsearch.seq;
  if (q.length < 2) { closeGlobalSearch(); return; }
  gsearch.timer = setTimeout(async () => {
    try {
      const r = await GET(`/v1/admin/search?q=${enc(q)}`);
      if (mySeq !== gsearch.seq) return; // a newer query is in flight
      renderGlobalSearch(r.data || {});
    } catch (err) {
      if (mySeq !== gsearch.seq) return;
      setHtml(gsearchBox(), h`<div class="gs-empty">${err && err.message ? err.message : "Search failed."}</div>`);
      gsearchBox().hidden = false;
    }
  }, 250);
}
function renderGlobalSearch(d) {
  const group = (title, items, render) => items && items.length ? h`<div class="gs-group"><div class="gs-title">${title}</div>${items.map(render)}</div>` : "";
  const parts = [
    group("Bookings", d.bookings, (b) => h`<button type="button" class="gs-item" ${act("gsOpen", "booking", b.bookingId)}><span class="mono strong">${b.bookingId}</span><span class="small muted">${[b.serviceName, label(b.status), b.locality].filter(Boolean).join(" · ")}</span></button>`),
    group("Customers", d.customers, (c) => h`<button type="button" class="gs-item" ${act("gsOpen", "customer", c.uid)}><span class="strong">${c.displayName || c.uid}</span><span class="small muted">${c.phone || c.uid}</span></button>`),
    group("Specialists", d.partners, (p) => h`<button type="button" class="gs-item" ${act("gsOpen", "partner", p.uid)}><span class="strong">${p.fullName}${p.isDemoAccount ? h` <span class="badge" data-tone="warn">DEMO</span>` : ""}</span><span class="small muted">${[p.phone, label(p.verificationStatus)].filter(Boolean).join(" · ")}</span></button>`),
  ].filter(Boolean);
  const empty = !parts.length ? h`<div class="gs-empty">No matches for “${d.query || ""}”.</div>` : "";
  const hidden = d.hidden && d.hidden.length ? h`<div class="gs-note">Not shown for your role: ${d.hidden.join(", ")}</div>` : "";
  setHtml(gsearchBox(), h`${parts}${empty}${hidden}`);
  gsearchBox().hidden = false;
  const input = document.getElementById("gsearch-input");
  if (input) input.setAttribute("aria-expanded", "true");
}
function gsOpen(kind, id) {
  closeGlobalSearch();
  if (kind === "booking") return openBooking(id);
  if (kind === "partner") return openPartner(id);
  return openCustomer(id);
}
document.addEventListener("click", (event) => {
  const root = document.getElementById("gsearch");
  if (root && !root.contains(event.target)) closeGlobalSearch();
});

const ACTIONS = Object.freeze({
  // Shell
  navigate: (_el, id) => navigate(id),
  goTo: (_el, id, patch) => goTo(id, patch),
  refreshView: () => refreshView(),
  closeOverlay: () => closeOverlay(),
  closeDialog: () => closeDialog(),
  signOut: () => signOut(),
  toggleTheme: () => toggleTheme(),
  openNav: () => openNav(),
  closeNav: () => closeNav(),
  toggleNavGroup: (_el, name) => toggleNavGroup(name),
  dialogTab: (_el, tabId) => dialogTab(tabId),
  // Bookings & dispatch
  openBooking: (_el, id) => openBooking(id),
  bookingStatus: (_el, status) => setState(VIEWS.bookings, { status, page: 1 }),
  bookingSort: (_el, key) => { const s = VIEWS.bookings.state; setState(VIEWS.bookings, { sortBy: key, sortOrder: s.sortBy === key && s.sortOrder === "desc" ? "asc" : "desc", page: 1 }); },
  bookingPage: (_el, page) => setState(VIEWS.bookings, { page }),
  bookingClear: () => setState(VIEWS.bookings, { status: "ALL", paymentStatus: "ALL", search: "", page: 1 }),
  bookingAutoAssign: (_el, id) => bookingAutoAssign(id),
  bookingAssign: (_el, id) => bookingAssign(id),
  bookingRelease: (_el, id) => bookingRelease(id),
  bookingStatusDialog: (_el, id, from, transitions) => bookingStatusDialog(id, from, transitions),
  bookingRefund: (_el, id, amount) => bookingRefund(id, amount),
  // Customers & security
  openCustomer: (_el, uid) => openCustomer(uid),
  customerPage: (_el, page) => setState(VIEWS.customers, { page }),
  revokeSession: (_el, id) => revokeSession(id),
  revokeAllSessions: (_el, uid) => revokeAllSessions(uid),
  sessionFilter: (_el, status) => setState(VIEWS.security, { status }),
  // Partners
  openPartner: (_el, uid) => openPartner(uid),
  partnerDuty: (_el, duty) => setState(VIEWS.partners, { duty, page: 1 }),
  partnerPage: (_el, page) => setState(VIEWS.partners, { page }),
  partnerClear: () => setState(VIEWS.partners, { status: "ALL", duty: "ALL", search: "", page: 1 }),
  partnerQueue: (_el, status, duty) => setState(VIEWS.partners, { status, duty, search: "", page: 1 }),
  partnerOnboard: () => partnerOnboard(),
  partnerTransition: (_el, uid, from, transitions) => partnerTransition(uid, from, transitions),
  partnerDoc: (_el, uid, type, status) => partnerDoc(uid, type, status),
  partnerBank: (_el, uid, status) => partnerBank(uid, status),
  partnerEvict: (_el, uid, name) => partnerEvict(uid, name),
  // Safety
  toggleSirenMute: () => safetyMonitor.toggleMute(),
  openIncident: (_el, id) => openIncident(id),
  incidentFilter: (_el, status) => setState(VIEWS.safety, { status, page: 1 }),
  incidentPage: (_el, page) => setState(VIEWS.safety, { page }),
  incidentAcknowledge: (_el, id) => incidentAcknowledge(id),
  incidentAssign: (_el, id, owner) => incidentAssign(id, owner),
  incidentResolve: (_el, id) => incidentResolve(id),
  incidentEvictPartner: (_el, id, name) => incidentEvictPartner(id, name),
  // Support
  ticketFilter: (_el, status) => setState(VIEWS.support, { status }),
  ticketTriage: (_el, id, status, note, bookingId) => ticketTriage(id, status, note, bookingId),
  ticketOpenBooking: (_el, id) => { closeDialog(); openBooking(id); },
  // Catalogue, pricing, plans, areas
  serviceCreate: () => serviceCreate(),
  serviceEdit: (_el, slug) => serviceEdit(slug),
  serviceDuplicateDialog: (_el, slug, name) => serviceDuplicateDialog(slug, name),
  serviceRetireDialog: (_el, slug, name) => serviceRetireDialog(slug, name),
  serviceRestore: (_el, slug, name) => serviceRestore(slug, name),
  serviceSetStatus: (_el, slug, status) => serviceSetStatus(slug, status),
  serviceToggleVisibility: (_el, slug, isVisible) => serviceToggleVisibility(slug, isVisible),
  serviceOptionsDrawer: (_el, slug) => serviceOptionsDrawer(slug),
  serviceAddOptionDialog: (_el, slug) => serviceAddOptionDialog(slug),
  serviceDeleteOption: (_el, slug, id, name) => serviceDeleteOption(slug, id, name),
  serviceAddAddonDialog: (_el, slug) => serviceAddAddonDialog(slug),
  serviceDeleteAddon: (_el, slug, id, name) => serviceDeleteAddon(slug, id, name),
  cataloguePage: (_el, page) => setState(VIEWS.catalogue, { page }),
  bundleToggle: (_el, id, active, name) => bundleToggle(id, active, name),
  planCreate: () => planCreate(),
  areaCreate: () => areaCreate(),
  areaStateToggle: (_el, state, active) => areaStateToggle(state, active),
  areaRegionToggle: (_el, region, active) => areaRegionToggle(region, active),
  areaUpdate: (_el, cityId, f, value) => areaUpdate(cityId, f, value),
  areaDelete: (_el, cityId, name) => areaDelete(cityId, name),
  // Finance & refunds
  payFilter: (_el, payStatus) => setState(VIEWS.finance, { payStatus, payPage: 1 }),
  payPage: (_el, payPage) => setState(VIEWS.finance, { payPage }),
  payoutFilter: (_el, payoutStatus) => setState(VIEWS.finance, { payoutStatus, payoutPage: 1 }),
  payoutPage: (_el, payoutPage) => setState(VIEWS.finance, { payoutPage }),
  payoutGenerate: () => payoutGenerate(),
  payoutSettle: (_el, id, partner, net, bank) => payoutSettle(id, partner, net, bank),
  refundFilter: (_el, refundStatus) => setState(VIEWS.refunds, { refundStatus, page: 1 }),
  refundPage: (_el, page) => setState(VIEWS.refunds, { page }),
  // Promotions & content
  couponCreate: () => couponCreate(),
  couponToggle: (_el, id, code, active) => couponToggle(id, code, active),
  couponRedemptions: (_el, id, code) => couponRedemptions(id, code),
  deviceReassign: (_el, scope, scopeId, campaignId) => deviceReassign(scope, scopeId, campaignId),
  bannerEdit: (_el, title) => bannerEdit(title),
  // Global search
  gsOpen: (_el, kind, id) => gsOpen(kind, id),
  // Audit
  openAudit: (_el, id) => openAudit(id),
  auditPage: (_el, page) => setState(VIEWS.audit, { page }),
});

const INPUT_ACTIONS = Object.freeze({
  globalSearch: (el) => globalSearchInput(el),
  bookingSearch: (el) => setState(VIEWS.bookings, { search: el.value.trim().slice(0, 80), page: 1 }, true),
  catalogueSearch: (el) => setState(VIEWS.catalogue, { search: el.value.trim().slice(0, 80), page: 1 }, true),
  customerSearch: (el) => setState(VIEWS.customers, { search: el.value.trim().slice(0, 80), page: 1 }, true),
  partnerSearch: (el) => setState(VIEWS.partners, { search: el.value.trim().slice(0, 80), page: 1 }, true),
});

const CHANGE_ACTIONS = Object.freeze({
  setAnalyticsTimeframe: (el) => {
    VIEWS.analytics.timeframe = el.value;
    load(VIEWS.analytics, { silent: false });
  },
  bookingStatus: (el) => setState(VIEWS.bookings, { status: el.value, page: 1 }),
  bookingPayment: (el) => setState(VIEWS.bookings, { paymentStatus: el.value, page: 1 }),
  catalogueCategory: (el) => setState(VIEWS.catalogue, { categoryId: el.value, page: 1 }),
  catalogueStatus: (el) => setState(VIEWS.catalogue, { status: el.value, page: 1 }),
  catalogueAvailability: (el) => setState(VIEWS.catalogue, { availability: el.value, page: 1 }),
  catalogueSort: (el) => { const [sortBy, sortOrder] = el.value.split(":"); setState(VIEWS.catalogue, { sortBy, sortOrder, page: 1 }); },
  partnerStatus: (el) => setState(VIEWS.partners, { status: el.value, page: 1 }),
  auditAction: (el) => setState(VIEWS.audit, { action: el.value, page: 1 }),
  pricingService: (el) => { VIEWS.pricing.slug = el.value; VIEWS.pricing.render(); },
});

const SUBMIT_ACTIONS = Object.freeze({
  signIn: (form) => signIn(form),
  dialogSubmit: (form) => dialogSubmit(form),
  pricingSave: (form) => pricingSave(form),
  settingsSave: (form) => settingsSave(form),
});

function readActionArgs(el) {
  if (el.dataset.args !== undefined) {
    try {
      const parsed = JSON.parse(el.dataset.args);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return el.dataset.arg !== undefined ? [el.dataset.arg] : [];
}

function runAction(registry, name, el, args) {
  const fn = Object.prototype.hasOwnProperty.call(registry, name) ? registry[name] : null;
  if (typeof fn !== "function") {
    console.error(`[admin] Refusing unknown action "${name}".`);
    return;
  }
  try {
    const out = fn(el, ...args);
    if (out && typeof out.then === "function") {
      // Guard against duplicate submission while the action is in flight.
      const isButton = el && el.tagName === "BUTTON";
      if (isButton) { el.dataset.busy = "true"; el.classList.add("is-busy"); }
      out.catch((err) => { console.error(`[admin] ${name} failed:`, err); if (err && err.message && err.kind !== "auth") toastError(err); })
        .finally(() => { if (isButton) { el.dataset.busy = "false"; el.classList.remove("is-busy"); } });
    }
  } catch (err) {
    console.error(`[admin] ${name} failed:`, err);
  }
}

document.addEventListener("click", (event) => {
  const el = event.target.closest("[data-action]");
  if (!el || el.disabled || el.getAttribute("aria-disabled") === "true" || el.dataset.busy === "true") return;
  event.preventDefault();
  runAction(ACTIONS, el.dataset.action, el, readActionArgs(el));
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && gsearchBox() && !gsearchBox().hidden) {
    closeGlobalSearch();
    return;
  }
  // "/" jumps to global search (unless the user is typing in a field).
  if (event.key === "/" && !(event.target && event.target.closest && event.target.closest("input, textarea, select, [contenteditable]"))) {
    const input = document.getElementById("gsearch-input");
    if (input) { event.preventDefault(); input.focus(); }
    return;
  }
  if (event.key === "Escape") {
    if (document.getElementById("dialog-layer")) closeDialog();
    else if (overlay.kind) closeOverlay();
    else closeNav();
    return;
  }
  const t = event.target;
  if ((event.key === "Enter" || event.key === " ") && t && t.matches && t.matches("tr[data-action], .kpi[data-action]")) {
    event.preventDefault();
    runAction(ACTIONS, t.dataset.action, t, readActionArgs(t));
  }
});
document.addEventListener("input", (event) => {
  const el = event.target.closest("[data-input-action]");
  if (el) runAction(INPUT_ACTIONS, el.dataset.inputAction, el, []);
});
document.addEventListener("change", (event) => {
  const el = event.target.closest("[data-change-action]");
  if (el) runAction(CHANGE_ACTIONS, el.dataset.changeAction, el, []);
});
document.addEventListener("submit", (event) => {
  const form = event.target.closest("[data-submit-action]");
  if (!form) return;
  event.preventDefault();
  runAction(SUBMIT_ACTIONS, form.dataset.submitAction, form, []);
});
window.addEventListener("hashchange", () => { if (session.key && session.permissions.size) mountRoute(); });

// ── 11. Boot ─────────────────────────────────────────────────────────────────
bootstrap();
