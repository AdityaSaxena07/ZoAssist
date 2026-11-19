/**
 * Partner job lifecycle: how to react when the server refuses a job step, and the
 * duration-extension request. Display and flow only: the server owns every
 * transition, OTP check and timestamp; the app re-reads the job instead of guessing.
 */

import { api, ApiError } from "./api";

export type JobStep = "LOAD" | "EN_ROUTE" | "ARRIVED" | "START_OTP" | "END_OTP" | "EXTENSION";

export type JobErrorKind =
  /** The partner session is no longer valid: sign out and go to partner login. */
  | "SESSION_EXPIRED"
  /** The job is no longer this partner's (cancelled, withdrawn or reassigned). */
  | "JOB_ENDED"
  /** The server's job state differs from the screen's: show why and re-read the job. */
  | "STATE_CONFLICT"
  /** Nothing reached the server or no answer came back: the step may or may not be recorded. */
  | "NETWORK"
  /** A refusal the partner can act on here (wrong code, unavailable for extension, …). */
  | "REJECTED";

export interface JobErrorOutcome {
  kind: JobErrorKind;
  message: string;
  /** Re-read the job from the server before the partner tries again. */
  resync: boolean;
  /** Attempts left on an OTP, only when the server sent a count. */
  remainingAttempts: number | null;
}

const ENDED_MESSAGE = "This job is no longer assigned to you. It may have been cancelled or reassigned.";
const NETWORK_MESSAGE =
  "Couldn't reach ZoAssist. Your step may not have been recorded. Check your connection; the job is re-checked before you retry.";

function isNetworkFailure(err: unknown): boolean {
  if (err instanceof ApiError) return err.status === 408 || err.code === "TIMEOUT";
  // fetch rejects with a TypeError when the request never got a response.
  return err instanceof TypeError || (err as any)?.name === "TypeError";
}

/**
 * Classifies a failed job request using the status codes and error codes that
 * `routes/partner.ts` actually returns for each step.
 */
export function classifyJobError(err: unknown, step: JobStep): JobErrorOutcome {
  const outcome = (kind: JobErrorKind, message: string, resync: boolean, remainingAttempts: number | null = null) => ({
    kind,
    message,
    resync,
    remainingAttempts,
  });

  if (isNetworkFailure(err)) return outcome("NETWORK", NETWORK_MESSAGE, true);
  if (!(err instanceof ApiError)) {
    return outcome("REJECTED", (err as any)?.message || "Something went wrong. Please try again.", true);
  }

  const { status, code } = err;
  const serverMessage = err.message || "The server refused this step.";

  if (status === 401) return outcome("SESSION_EXPIRED", "Your partner session has ended. Please sign in again.", false);

  switch (step) {
    case "LOAD":
      // 403: no live assignment for this partner (cancelled/rejected/expired); 404: booking gone.
      if (status === 403 || status === 404) return outcome("JOB_ENDED", ENDED_MESSAGE, false);
      break;
    case "EN_ROUTE":
    case "ARRIVED":
      // 404 "Active assignment not found": the assignment was closed.
      if (status === 404) return outcome("JOB_ENDED", ENDED_MESSAGE, false);
      // 409 BOOKING_NOT_ACTIVE: booking cancelled, completed or held by someone else.
      if (status === 409) return outcome("STATE_CONFLICT", serverMessage, true);
      break;
    case "START_OTP":
    case "END_OTP":
      if (status === 403) return outcome("JOB_ENDED", ENDED_MESSAGE, false);
      if (status === 429) return outcome("REJECTED", serverMessage, false, 0);
      // OTP_NOT_ISSUED needs operations; re-reading will not change it.
      if (status === 409 && code === "OTP_NOT_ISSUED") return outcome("REJECTED", serverMessage, false);
      // BOOKING_STATE_CONFLICT, or the job moved on another device.
      if (status === 409) return outcome("STATE_CONFLICT", serverMessage, true);
      if (status === 400) {
        if (typeof err.remainingAttempts === "number") {
          return outcome("REJECTED", serverMessage, false, err.remainingAttempts);
        }
        // PARTNER_NOT_ARRIVED, "already in progress", "already completed", "must be in progress".
        return outcome("STATE_CONFLICT", serverMessage, true);
      }
      break;
    case "EXTENSION":
      // 403: assignment is not IN_PROGRESS; 400 here is also a status mismatch or bad duration.
      if (status === 403) return outcome("STATE_CONFLICT", serverMessage, true);
      if (status === 409) return outcome("REJECTED", serverMessage, false); // PARTNER_UNAVAILABLE
      if (status === 400) return outcome("REJECTED", serverMessage, true);
      break;
  }

  if (status >= 500) {
    return outcome("NETWORK", "ZoAssist couldn't complete this step right now. Please try again.", true);
  }
  return outcome("REJECTED", serverMessage, true);
}

// ─── Duration extensions ──────────────────────────────────────────────────────

/** The only durations `POST /partner/jobs/:id/request-extension` accepts. */
export const EXTENSION_DURATIONS = [15, 30, 45, 60] as const;
export type ExtensionDuration = (typeof EXTENSION_DURATIONS)[number];

export class PartnerSessionMissingError extends Error {
  constructor() {
    super("Your partner session has ended. Please sign in again.");
    this.name = "PartnerSessionMissingError";
  }
}

/**
 * Requests extra time for a job in progress. Sends the body the server validates
 * (`durationMinutes`), always with the partner's own session token: with no partner
 * token it refuses instead of letting the API client fall back to a customer token.
 */
export async function requestPartnerExtension(
  bookingId: string,
  durationMinutes: ExtensionDuration,
  partnerToken: string | null | undefined,
  reason?: string,
): Promise<{ extension: ServerExtension | null; message: string | null }> {
  const token = typeof partnerToken === "string" ? partnerToken.trim() : "";
  if (!token) throw new PartnerSessionMissingError();
  if (!EXTENSION_DURATIONS.includes(durationMinutes)) {
    throw new Error("Choose 15, 30, 45 or 60 minutes.");
  }
  const res = await api.post<{ data?: { extension?: ServerExtension; message?: string } }>(
    `/partner/jobs/${encodeURIComponent(bookingId)}/request-extension`,
    { durationMinutes, ...(reason ? { reason } : {}) },
    token,
  );
  return { extension: res?.data?.extension ?? null, message: res?.data?.message ?? null };
}

/** Extension record as stored on the booking (`bookingExtensionSchema`). */
export interface ServerExtension {
  extensionId?: string;
  durationMinutes?: number;
  status?: string;
  requestedBy?: string;
  previousWindowEnd?: string;
  newWindowEnd?: string;
  createdAt?: string;
}

export interface ExtensionRow {
  id: string;
  minutes: number;
  statusLabel: string;
  tone: "pending" | "approved" | "rejected";
  detail: string | null;
}

const EXTENSION_STATUS: Record<string, { label: string; tone: ExtensionRow["tone"] }> = {
  PENDING: { label: "Waiting for customer confirmation", tone: "pending" },
  APPROVED: { label: "Approved", tone: "approved" },
  COMPLETED: { label: "Approved", tone: "approved" },
  REJECTED: { label: "Declined by customer", tone: "rejected" },
};

/** The booking's extensions as the server recorded them; unknown statuses are skipped. */
export function summarizeExtensions(extensions: unknown): ExtensionRow[] {
  if (!Array.isArray(extensions)) return [];
  const rows: ExtensionRow[] = [];
  extensions.forEach((raw: ServerExtension, idx) => {
    const status = EXTENSION_STATUS[String(raw?.status ?? "")];
    const minutes = Number(raw?.durationMinutes);
    if (!status || !Number.isFinite(minutes) || minutes <= 0) return;
    const detail =
      status.tone === "approved" && raw.newWindowEnd
        ? `Visit now ends at ${raw.newWindowEnd}`
        : status.tone === "pending" && raw.newWindowEnd
          ? `Would end at ${raw.newWindowEnd}`
          : null;
    rows.push({ id: raw.extensionId || `ext-${idx}`, minutes, statusLabel: status.label, tone: status.tone, detail });
  });
  return rows;
}

/** True while an extension waits for the customer; a second request would stack on it. */
export function hasPendingExtension(extensions: unknown): boolean {
  return summarizeExtensions(extensions).some((r) => r.tone === "pending");
}
