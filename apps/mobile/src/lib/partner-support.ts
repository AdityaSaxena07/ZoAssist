/**
 * ZoAssist partner support line, only when configured at build time with
 * EXPO_PUBLIC_PARTNER_SUPPORT_PHONE. No number is ever assumed: when unset or
 * malformed this returns null and the support screen says so.
 */
export function partnerSupportPhone(raw: string | undefined = process.env["EXPO_PUBLIC_PARTNER_SUPPORT_PHONE"]): string | null {
  const value = (raw ?? "").trim();
  return /^\+?[0-9][0-9\s-]{5,}$/.test(value) ? value : null;
}

/** India's national emergency number (ERSS): police, ambulance, fire. */
export const EMERGENCY_NUMBER = "112";
