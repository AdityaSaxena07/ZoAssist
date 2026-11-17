import { formatTime12h } from "./booking-status";

/**
 * Presentation helpers for partner earnings. Display only: amounts come from the
 * server (`/v1/partner/earnings`, `/v1/partner/jobs`) and are never recalculated here.
 */

/**
 * Rupees from paise, keeping paise when the amount is not whole, so that the lines
 * of a breakdown add up to the total shown (₹198.40 + ₹79.20 − ₹2.78 = ₹274.82).
 */
export function formatRupees(paise: number): string {
  const safe = Number.isFinite(paise) ? Math.round(paise) : 0;
  const sign = safe < 0 ? "−" : "";
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rest = abs % 100;
  const grouped = rupees.toLocaleString("en-IN");
  return `${sign}₹${grouped}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}

export interface JobEarnings {
  baseFarePaise?: number;
  extensionsFarePaise?: number;
  incentivesPaise?: number;
  deductionsPaise?: number;
  netEarningsPaise: number;
  status?: string;
}

export interface BreakdownLine {
  label: string;
  /** Signed paise: deductions are negative. */
  paise: number;
}

/**
 * The lines that make up a job's net payout, in the order a partner reads them.
 * Zero-value optional lines (extensions, incentives) are omitted.
 */
export function earningsBreakdown(e: JobEarnings): BreakdownLine[] {
  const lines: BreakdownLine[] = [{ label: "Base fare", paise: e.baseFarePaise ?? 0 }];
  if (e.extensionsFarePaise) lines.push({ label: "Extensions", paise: e.extensionsFarePaise });
  if (e.incentivesPaise) lines.push({ label: "Incentives", paise: e.incentivesPaise });
  if (e.deductionsPaise) lines.push({ label: "TDS", paise: -Math.abs(e.deductionsPaise) });
  return lines;
}

/** True when the breakdown lines add up to the server's net amount. */
export function breakdownReconciles(e: JobEarnings): boolean {
  const sum = earningsBreakdown(e).reduce((acc, l) => acc + l.paise, 0);
  return Math.round(sum) === Math.round(e.netEarningsPaise);
}

/** "12:00 - 15:15" -> "12:00 PM – 3:15 PM"; other text is returned trimmed. */
export function formatTimeWindow(window?: string | null): string | null {
  if (!window || !window.trim()) return null;
  const parts = window.split(/\s*[-–]\s*/);
  if (parts.length === 2 && parts.every((p) => /^\d{1,2}:\d{2}$/.test(p))) {
    return `${formatTime12h(parts[0]!)} – ${formatTime12h(parts[1]!)}`;
  }
  return window.trim();
}

/** "general-housekeeping" -> "General Housekeeping". */
export function humanizeSlug(slug?: string | null): string {
  if (!slug) return "";
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/** Joins the parts of an address that exist; null when nothing is known. */
export function formatLocality(locality?: string | null, city?: string | null): string | null {
  const parts = [locality, city].map((p) => (p ?? "").trim()).filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}
