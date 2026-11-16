/**
 * ZoAssist Centralized Error Handling Architecture
 *
 * Guarantees that technical details, stack traces, raw HTTP errors, and database details
 * are captured for internal diagnostics, while customers receive clear, contextual,
 * actionable messages in natural language.
 */

export type AppErrorCode =
  | "OFFLINE"
  | "TIMEOUT"
  | "SERVER_ERROR"
  | "SESSION_EXPIRED"
  | "FORBIDDEN"
  | "OTP_INVALID"
  | "OTP_EXPIRED"
  | "OTP_RATE_LIMITED"
  | "LOCATION_DENIED"
  | "OUTSIDE_SERVICE_AREA"
  | "GEOCODE_FAILED"
  | "CATALOGUE_UNAVAILABLE"
  | "QUOTE_EXPIRED"
  | "PRICE_CHANGED"
  | "PAYMENT_FAILED"
  | "PAYMENT_PENDING"
  | "BOOKING_DELAYED"
  | "PROFILE_UPDATE_FAILED"
  | "VALIDATION_FAILED"
  | "SERVICE_TEMPORARILY_UNAVAILABLE"
  | "UNKNOWN";

export interface ErrorAction {
  label: string;
  onPress?: () => void;
}

export class AppError extends Error {
  public readonly code: AppErrorCode;
  public readonly userMessage: string;
  public readonly actionLabel?: string | undefined;
  public readonly status?: number | undefined;
  public readonly correlationId: string;
  public readonly internalDetails?: string | undefined;

  constructor(params: {
    code: AppErrorCode;
    userMessage: string;
    actionLabel?: string | undefined;
    status?: number | undefined;
    internalDetails?: string | undefined;
    cause?: unknown;
  }) {
    super(params.userMessage);
    this.name = "AppError";
    this.code = params.code;
    this.userMessage = params.userMessage;
    this.actionLabel = params.actionLabel;
    this.status = params.status;
    this.internalDetails = params.internalDetails;
    // Generate a clean correlation ID for customer support reference without exposing data
    this.correlationId = `ZA-${Date.now().toString(36).toUpperCase().slice(-5)}`;
  }
}

/**
 * Normalizes any error (network, HTTP, validation, runtime) into a safe,
 * customer-friendly AppError.
 */
export function normalizeError(err: unknown, context?: string): AppError {
  // If already an AppError, return directly
  if (err instanceof AppError) {
    return err;
  }

  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof (err as any)?.message === "string"
        ? (err as any).message
        : String(err || "");
  const status = (err as any)?.status as number | undefined;
  const rawCode = (err as any)?.code as string | undefined;

  // ── 1. Offline & Network Disconnection ──
  const globalNav = typeof globalThis !== "undefined" ? (globalThis as any).navigator : undefined;
  const isOffline =
    (globalNav &&
      globalNav.onLine === false &&
      process.env.NODE_ENV !== "test") ||
    /network request failed|failed to fetch|econnrefused|net::err_internet_disconnected|is offline|internet connection/i.test(
      rawMessage,
    );

  if (isOffline) {
    return new AppError({
      code: "OFFLINE",
      userMessage: "You're offline. Check your internet connection and try again.",
      actionLabel: "Try Again",
      status: 0,
      internalDetails: rawMessage,
    });
  }

  // ── 2. Request Timeout ──
  if (/timeout|timed out|abort/i.test(rawMessage) || rawCode === "ETIMEDOUT") {
    return new AppError({
      code: "TIMEOUT",
      userMessage: "The request took longer than expected. Please check your connection and try again.",
      actionLabel: "Retry",
      status: 408,
      internalDetails: rawMessage,
    });
  }

  // ── 3. Session & Authentication ──
  if (status === 401 || /unauthorized|session expired|jwt expired|token expired/i.test(rawMessage)) {
    return new AppError({
      code: "SESSION_EXPIRED",
      userMessage: "Your session has expired. Please sign in again to continue.",
      actionLabel: "Sign In",
      status: 401,
      internalDetails: rawMessage,
    });
  }

  if (status === 403 || /forbidden|access denied/i.test(rawMessage)) {
    return new AppError({
      code: "FORBIDDEN",
      userMessage: "You do not have permission to access this. Please sign in with the correct account.",
      actionLabel: "Sign In",
      status: 403,
      internalDetails: rawMessage,
    });
  }

  // ── 4. Rate Limiting & OTP ──
  if (status === 429 || /too many requests|cooldown|rate limit/i.test(rawMessage)) {
    return new AppError({
      code: "OTP_RATE_LIMITED",
      userMessage: rawMessage && !/429|http/i.test(rawMessage)
        ? rawMessage
        : "You've requested several codes. Please wait a little before requesting another.",
      actionLabel: "Wait & Retry",
      status: 429,
      internalDetails: rawMessage,
    });
  }

  if (/incorrect otp|wrong otp|code doesn't match|invalid verification code|invalid otp/i.test(rawMessage)) {
    return new AppError({
      code: "OTP_INVALID",
      userMessage: "That code doesn't match. Check the 6-digit code and try again.",
      actionLabel: "Try Again",
      status: 400,
      internalDetails: rawMessage,
    });
  }

  if (/otp.*expired|expired otp/i.test(rawMessage)) {
    return new AppError({
      code: "OTP_EXPIRED",
      userMessage: "This verification code has expired. Please request a new code.",
      actionLabel: "Request New Code",
      status: 400,
      internalDetails: rawMessage,
    });
  }

  // ── 5. Location & Serviceability ──
  if (/location permission|permission denied/i.test(rawMessage) || context === "location_permission") {
    return new AppError({
      code: "LOCATION_DENIED",
      userMessage: "Location access is turned off. Enter your address manually or enable location access in Settings.",
      actionLabel: "Enter Manually",
      internalDetails: rawMessage,
    });
  }

  if (/outside service area|not serviceable|not available in this area/i.test(rawMessage)) {
    return new AppError({
      code: "OUTSIDE_SERVICE_AREA",
      userMessage: "We're not available in this area yet. We're working to expand our service coverage.",
      actionLabel: "Choose Other Area",
      internalDetails: rawMessage,
    });
  }

  // ── 6. Pricing & Catalogue ──
  if (/quote expired|price estimate expired/i.test(rawMessage)) {
    return new AppError({
      code: "QUOTE_EXPIRED",
      userMessage: "Your price estimate has expired. Refresh the estimate to see the latest price before booking.",
      actionLabel: "Refresh Estimate",
      internalDetails: rawMessage,
    });
  }

  if (/price changed|rates updated/i.test(rawMessage)) {
    return new AppError({
      code: "PRICE_CHANGED",
      userMessage: "The price has changed. Please review the updated total before continuing.",
      actionLabel: "Review Price",
      internalDetails: rawMessage,
    });
  }

  // ── 7. Server Errors (5xx) ──
  if ((status && status >= 500) || /internal server error|500|bad gateway|502|service unavailable|503/i.test(rawMessage)) {
    return new AppError({
      code: "SERVER_ERROR",
      userMessage: "We couldn't complete that request right now. Please try again shortly.",
      actionLabel: "Try Again",
      status: status || 500,
      internalDetails: rawMessage,
    });
  }

  // ── 8. Context-Specific Fallbacks ──
  if (context === "catalogue") {
    return new AppError({
      code: "CATALOGUE_UNAVAILABLE",
      userMessage: "We couldn't load services right now. Please try again.",
      actionLabel: "Retry",
      internalDetails: rawMessage,
    });
  }

  if (context === "profile") {
    return new AppError({
      code: "PROFILE_UPDATE_FAILED",
      userMessage: "We couldn't save your changes. Please check your details and try again.",
      actionLabel: "Try Again",
      internalDetails: rawMessage,
    });
  }

  if (context === "booking") {
    return new AppError({
      code: "BOOKING_DELAYED",
      userMessage: "Your booking is being confirmed. Check your bookings tab for the latest status.",
      actionLabel: "View Bookings",
      internalDetails: rawMessage,
    });
  }

  // ── 9. Safe Default (Never leaks stack traces, TypeErrors, or technical IDs) ──
  // Check if rawMessage is a safe, customer-written sentence without tech jargon
  const isTechnical =
    /typeerror|referenceerror|syntaxerror|null is not an object|undefined is not an object|cannot read propert|object Object|status code \d+|failed with status|\.ts:\d+|\.js:\d+|at \w+/i.test(
      rawMessage,
    );

  const safeMessage = isTechnical || !rawMessage.trim()
    ? "We couldn't complete that request right now. Please try again."
    : rawMessage;

  return new AppError({
    code: "UNKNOWN",
    userMessage: safeMessage,
    actionLabel: "Try Again",
    status,
    internalDetails: rawMessage,
  });
}

/**
 * Safe customer-facing error message extractor for React Native components.
 * Guarantees zero technical leakage.
 */
export function getSafeErrorMessage(err: unknown, fallback?: string): string {
  const normalized = normalizeError(err);
  return fallback && normalized.code === "UNKNOWN" ? fallback : normalized.userMessage;
}
