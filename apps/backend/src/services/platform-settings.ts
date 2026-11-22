/**
 * Operator configuration without code changes (TSK-PAYMENT-WORKER-UX-001, P4).
 *
 * A CLOSED registry: only the keys below exist, each with a type, bounds, a safe default and a
 * real consumer in the code. Nothing here can hold a secret, run code, change payment
 * verification, or touch commercial policy (prices, commission, refund windows). Every write is
 * validated, version-checked and audited (routes/admin.ts).
 */
import { PlatformSetting } from "../models/PlatformSetting.js";

export type SettingType = "boolean" | "integer" | "string" | "enum" | "template";

export interface SettingDefinition {
  key: string;
  group: "Operations" | "Bookings" | "Support" | "Notifications";
  label: string;
  description: string;
  type: SettingType;
  default: boolean | number | string;
  min?: number;
  max?: number;
  maxLength?: number;
  options?: readonly string[];
  /** Placeholders a template may use, e.g. {bookingId}. Unknown placeholders are rejected. */
  placeholders?: readonly string[];
  /** Exposed without auth via GET /v1/config/public (never true for anything sensitive). */
  public: boolean;
  /** Where the value takes effect, shown to operators. */
  consumer: string;
  pattern?: RegExp;
  patternHint?: string;
}

const BOOKING_PLACEHOLDERS = ["bookingId", "serviceName"] as const;
const PARTNER_PLACEHOLDERS = ["bookingId", "serviceName", "partnerName"] as const;

/**
 * Notification copy overrides. Empty (the default) keeps the built-in text in
 * lib/notification-service.ts; `example` is a suggested wording shown to operators.
 */
function template(type: string, label: string, title: string, body: string, placeholders: readonly string[]): SettingDefinition[] {
  return [
    {
      key: `notifications.${type}.title`,
      group: "Notifications",
      label: `${label}: title`,
      description: `Push and in-app title. Empty uses the built-in text. Example: "${title}"`,
      type: "template",
      default: "",
      maxLength: 60,
      placeholders,
      public: false,
      consumer: "Customer push + in-app notification",
    },
    {
      key: `notifications.${type}.body`,
      group: "Notifications",
      label: `${label}: message`,
      description: `Push and in-app message. Empty uses the built-in text. Example: "${body}"`,
      type: "template",
      default: "",
      maxLength: 200,
      placeholders,
      public: false,
      consumer: "Customer push + in-app notification",
    },
  ];
}

export const SETTINGS_REGISTRY: readonly SettingDefinition[] = Object.freeze([
  {
    key: "ops.announcement.enabled",
    group: "Operations",
    label: "Show customer announcement",
    description: "Shows a short banner at the top of the customer home screen.",
    type: "boolean",
    default: false,
    public: true,
    consumer: "Customer app home screen",
  },
  {
    key: "ops.announcement.message",
    group: "Operations",
    label: "Announcement text",
    description: "One short sentence, e.g. \"Heavy rain today: arrivals may take a little longer.\"",
    type: "string",
    default: "",
    maxLength: 140,
    public: true,
    consumer: "Customer app home screen",
  },
  {
    key: "ops.announcement.tone",
    group: "Operations",
    label: "Announcement style",
    description: "Info for news, warning for disruptions.",
    type: "enum",
    default: "info",
    options: ["info", "warning"],
    public: true,
    consumer: "Customer app home screen",
  },
  {
    key: "bookings.instantBookingEnabled",
    group: "Bookings",
    label: "Allow instant bookings",
    description: "Turn off to pause instant (within ~45 min) bookings, e.g. when few workers are online. Scheduled bookings are unaffected.",
    type: "boolean",
    default: true,
    public: true,
    consumer: "POST /v1/bookings (enforced on the server) and the customer schedule screen",
  },
  {
    key: "checkout.paymentHoldMinutes",
    group: "Bookings",
    label: "Payment hold (minutes)",
    description: "How long an unpaid booking keeps its slot before it is released.",
    type: "integer",
    default: 10,
    min: 5,
    max: 30,
    public: false,
    consumer: "Abandoned-checkout sweeper and the worker slot hold (hold = this + 5 min grace)",
  },
  {
    key: "recovery.escalateAfterHours",
    group: "Bookings",
    label: "Escalate unresolved paid-booking issues after (hours)",
    description:
      "When a paid booking loses its time slot, the customer is asked to reschedule or take a refund. If they have not chosen within this many hours (or by the original visit time, whichever is sooner), the case is escalated to the support queue. Provisional value pending owner confirmation; escalation never refunds automatically.",
    type: "integer",
    default: 12,
    min: 1,
    max: 72,
    public: false,
    consumer: "Fulfilment recovery sweeper (CDE-007)",
  },
  {
    key: "support.phone",
    group: "Support",
    label: "Customer support phone",
    description: "Shown in the app's help section. Indian number with country code.",
    type: "string",
    default: "",
    maxLength: 16,
    pattern: /^$|^\+91[6-9]\d{9}$/,
    patternHint: "Use +91 followed by a 10-digit mobile number, or leave empty.",
    public: true,
    consumer: "Customer help & support screen",
  },
  {
    key: "support.hours",
    group: "Support",
    label: "Support hours",
    description: "e.g. \"Every day, 8 AM – 10 PM\".",
    type: "string",
    default: "Every day, 8 AM – 10 PM",
    maxLength: 60,
    public: true,
    consumer: "Customer help & support screen",
  },
  ...template("BOOKING_CONFIRMED", "Booking confirmed", "Booking confirmed", "Your {serviceName} booking {bookingId} is confirmed.", BOOKING_PLACEHOLDERS),
  ...template("PARTNER_ASSIGNED", "Specialist assigned", "Specialist assigned", "{partnerName} will take care of your booking {bookingId}.", PARTNER_PLACEHOLDERS),
  ...template("PARTNER_EN_ROUTE", "Specialist on the way", "On the way", "{partnerName} is on the way to you.", PARTNER_PLACEHOLDERS),
  ...template("JOB_COMPLETED", "Visit completed", "Visit completed", "Your {serviceName} visit ({bookingId}) is complete. Thank you!", BOOKING_PLACEHOLDERS),
  ...template("BOOKING_CANCELLED", "Booking cancelled", "Booking cancelled", "Your booking {bookingId} has been cancelled.", BOOKING_PLACEHOLDERS),
]);

const REGISTRY = new Map(SETTINGS_REGISTRY.map((d) => [d.key, d]));

export function getSettingDefinition(key: string): SettingDefinition | undefined {
  return REGISTRY.get(key);
}

/** Returns a normalised value, or throws Error(message) describing why it is invalid. */
export function validateSettingValue(def: SettingDefinition, raw: unknown): boolean | number | string {
  switch (def.type) {
    case "boolean":
      if (typeof raw !== "boolean") throw new Error(`${def.label} must be on or off.`);
      return raw;
    case "integer": {
      const n = typeof raw === "string" && /^-?\d+$/.test(raw.trim()) ? Number(raw) : raw;
      if (typeof n !== "number" || !Number.isInteger(n)) throw new Error(`${def.label} must be a whole number.`);
      if ((def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) {
        throw new Error(`${def.label} must be between ${def.min} and ${def.max}.`);
      }
      return n;
    }
    case "enum":
      if (typeof raw !== "string" || !def.options?.includes(raw)) throw new Error(`${def.label} must be one of: ${def.options?.join(", ")}.`);
      return raw;
    case "string":
    case "template": {
      if (typeof raw !== "string") throw new Error(`${def.label} must be text.`);
      // Plain text only: collapse whitespace, strip control characters and markup brackets.
      const v = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
      if (/[<>]/.test(v)) throw new Error(`${def.label} cannot contain < or >.`);
      if (def.maxLength !== undefined && v.length > def.maxLength) throw new Error(`${def.label} must be at most ${def.maxLength} characters.`);
      if (def.pattern && !def.pattern.test(v)) throw new Error(def.patternHint || `${def.label} has an invalid format.`);
      if (def.type === "template") {
        const used = [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
        const unknown = used.filter((p) => !def.placeholders?.includes(p));
        if (unknown.length) {
          throw new Error(`${def.label}: unknown placeholder {${unknown[0]}}. Allowed: ${(def.placeholders || []).map((p) => `{${p}}`).join(", ")}.`);
        }
        if (/[{}]/.test(v.replace(/\{\w+\}/g, ""))) throw new Error(`${def.label} has an unmatched { or }.`);
      }
      return v;
    }
  }
}

export interface ResolvedSetting {
  key: string;
  value: boolean | number | string;
  isDefault: boolean;
  version: number;
  updatedAt: Date | null;
  updatedBy: string | null;
}

const CACHE_TTL_MS = 10_000;
let cache: { at: number; values: Map<string, ResolvedSetting> } | null = null;

export function invalidateSettingsCache(): void {
  cache = null;
}

/** All settings, defaults merged with stored overrides. Cached briefly; stored values that no longer validate fall back to defaults. */
export async function getAllSettings(): Promise<Map<string, ResolvedSetting>> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.values;
  const stored = await PlatformSetting.find({ key: { $in: [...REGISTRY.keys()] } }).lean();
  const byKey = new Map(stored.map((s: any) => [s.key, s]));
  const values = new Map<string, ResolvedSetting>();
  for (const def of SETTINGS_REGISTRY) {
    const s: any = byKey.get(def.key);
    let value = def.default;
    let isDefault = true;
    if (s && s.value !== null && s.value !== undefined) {
      try {
        value = validateSettingValue(def, s.value);
        isDefault = false;
      } catch {
        // Corrupt or outdated stored value: keep the safe default.
      }
    }
    values.set(def.key, {
      key: def.key,
      value,
      isDefault,
      version: s?.version ?? 0,
      updatedAt: s?.updatedAt ?? null,
      updatedBy: s?.updatedBy ?? null,
    });
  }
  cache = { at: Date.now(), values };
  return values;
}

/** One setting's effective value. Never throws for a registered key (falls back to the default on DB errors). */
export async function getSetting<T extends boolean | number | string>(key: string): Promise<T> {
  const def = REGISTRY.get(key);
  if (!def) throw new Error(`Unknown setting ${key}`);
  try {
    return (await getAllSettings()).get(key)!.value as T;
  } catch {
    return def.default as T;
  }
}

export async function getPublicSettings(): Promise<Record<string, boolean | number | string>> {
  const all = await getAllSettings();
  const out: Record<string, boolean | number | string> = {};
  for (const def of SETTINGS_REGISTRY) if (def.public) out[def.key] = all.get(def.key)!.value;
  return out;
}

export class SettingsValidationError extends Error {
  constructor(public readonly errors: Record<string, string>) {
    super("Some settings are invalid.");
  }
}
export class SettingsConflictError extends Error {
  /** Keys already written before the conflict was hit (audited by the caller). */
  public applied: SettingChange[] = [];
  constructor(public readonly keys: string[]) {
    super("Settings were changed by someone else. Reload and try again.");
  }
}

export interface SettingChange {
  key: string;
  before: boolean | number | string;
  after: boolean | number | string;
}

/**
 * Validates every change first (all-or-nothing), then writes each key with a version
 * compare-and-set. `expectedVersions` comes from the GET the operator edited; a mismatch means a
 * concurrent edit and nothing is written for that key.
 */
export async function updateSettings(
  changes: Record<string, unknown>,
  expectedVersions: Record<string, number | undefined>,
  actor: string,
): Promise<SettingChange[]> {
  const errors: Record<string, string> = {};
  const normalized: Array<[SettingDefinition, boolean | number | string]> = [];
  for (const [key, raw] of Object.entries(changes)) {
    // Every change must state the version the operator edited (optimistic concurrency).
    if (typeof expectedVersions[key] !== "number") {
      errors[key] = "Missing expected version; reload the settings and try again.";
      continue;
    }
    const def = REGISTRY.get(key);
    if (!def) {
      errors[key] = "Unknown setting.";
      continue;
    }
    try {
      normalized.push([def, validateSettingValue(def, raw)]);
    } catch (e) {
      errors[key] = (e as Error).message;
    }
  }
  if (Object.keys(errors).length) throw new SettingsValidationError(errors);

  invalidateSettingsCache();
  const current = await getAllSettings();
  const conflicts = normalized
    .map(([def]) => def.key)
    .filter((k) => typeof expectedVersions[k] === "number" && expectedVersions[k] !== current.get(k)!.version);
  if (conflicts.length) throw new SettingsConflictError(conflicts);

  const applied: SettingChange[] = [];
  for (const [def, value] of normalized) {
    const before = current.get(def.key)!;
    if (before.value === value) continue;
    const filter = before.version === 0 ? { key: def.key, $or: [{ version: { $exists: false } }, { version: 0 }] } : { key: def.key, version: before.version };
    try {
      const res = await PlatformSetting.findOneAndUpdate(
        filter,
        { $set: { key: def.key, value, updatedBy: actor, version: before.version + 1 } },
        { upsert: before.version === 0, returnDocument: "after" },
      );
      if (!res) throw new SettingsConflictError([def.key]);
    } catch (e: any) {
      // A concurrent edit between the version check and this write: stop, and report exactly
      // which keys were already applied so they are audited (no silent partial change).
      const conflict = e instanceof SettingsConflictError ? e : e?.code === 11000 ? new SettingsConflictError([def.key]) : null;
      if (!conflict) throw e;
      conflict.applied = applied;
      invalidateSettingsCache();
      throw conflict;
    }
    applied.push({ key: def.key, before: before.value, after: value });
  }
  invalidateSettingsCache();
  return applied;
}

/** Fills {placeholder}s; unknown or missing values render as sensible words, never "undefined". */
/** Operator override for a notification type, rendered; null when no override is set. */
export async function getNotificationOverride(
  type: string,
  vars: Record<string, string | undefined | null>,
): Promise<{ title: string | null; body: string | null }> {
  const titleKey = `notifications.${type}.title`;
  const bodyKey = `notifications.${type}.body`;
  if (!REGISTRY.has(titleKey)) return { title: null, body: null };
  try {
    const all = await getAllSettings();
    const t = String(all.get(titleKey)?.value ?? "");
    const b = String(all.get(bodyKey)?.value ?? "");
    return { title: t ? renderTemplate(t, vars) : null, body: b ? renderTemplate(b, vars) : null };
  } catch {
    return { title: null, body: null };
  }
}

export function renderTemplate(tpl: string, vars: Record<string, string | undefined | null>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const v = vars[name];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v);
    return name === "partnerName" ? "Your specialist" : name === "serviceName" ? "service" : "";
  }).replace(/\s+/g, " ").trim();
}
