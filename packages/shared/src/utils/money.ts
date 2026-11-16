/**
 * Money utilities — all amounts in integer paise (1 INR = 100 paise).
 * Never use floating-point arithmetic for monetary calculations.
 */

/**
 * Multiplies unitPaise by qty using integer arithmetic.
 */
export function multiplyPaise(unitPaise: number, qty: number): number {
  return Math.round(unitPaise * qty);
}

/**
 * Sums an array of paise amounts.
 */
export function sumPaise(amounts: number[]): number {
  return amounts.reduce((acc, n) => acc + n, 0);
}

/**
 * Applies a discount. Returns the discounted amount, floored to 0.
 */
export function applyDiscount(totalPaise: number, discountPaise: number): number {
  return Math.max(0, totalPaise - discountPaise);
}

/**
 * Formats a paise amount as an INR currency string for display.
 * e.g. 24900 → "₹249"
 */
export function formatINR(amountPaise: number): string {
  const safePaise = typeof amountPaise === "number" && !isNaN(amountPaise) ? amountPaise : 0;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 0,
    }).format(safePaise / 100);
  } catch {
    return `₹${Math.round(safePaise / 100)}`;
  }
}

/**
 * Converts a rupee float string (e.g. "249.00") to integer paise.
 * Use only at integration boundaries (e.g. Razorpay responses).
 */
export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

/**
 * Standard ZoAssist service fee in paise.
 * Must match the backend constant — never override client-side.
 */
export const SERVICE_FEE_PAISE = 1900; // ₹19
