/** Removes the spaces and dashes people and seed data use inside phone numbers. */
export function normalizePhone(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

/**
 * Builds an anchored regex that matches a stored phone number written with or
 * without spaces/dashes (e.g. "+91 98765 43210" for "+919876543210"), so lookups
 * run as one database query instead of loading every profile into memory.
 */
export function phoneMatchRegex(phone: string): RegExp {
  const digits = normalizePhone(phone).replace(/^\+/, "").replace(/\D/g, "");
  return new RegExp(`^\\+?${digits.split("").join("[\\s-]*")}$`);
}
