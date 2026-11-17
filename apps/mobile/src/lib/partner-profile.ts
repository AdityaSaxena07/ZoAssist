import { humanizeStatus } from "./booking-status";

/**
 * Describes a partner's settlement bank account strictly from what the server
 * returns (`GET /v1/partner/profile` → kyc.bankAccount). Never fills in sample
 * account numbers or banks, and never treats the partner's own approval as bank
 * verification: those are separate checks.
 */

export interface BankAccountData {
  maskedAccountNumber?: string | null;
  bankName?: string | null;
  ifscCode?: string | null;
  accountHolderName?: string | null;
  verificationStatus?: string | null;
}

export type BankTone = "verified" | "pending" | "problem" | "missing";

export interface BankAccountView {
  hasAccount: boolean;
  rows: Array<{ label: string; value: string }>;
  statusLabel: string;
  tone: BankTone;
  payoutNote: string;
}

const NOT_PROVIDED = "Not provided";

export function describeBankAccount(bank?: BankAccountData | null): BankAccountView {
  const status = (bank?.verificationStatus || "NOT_SUBMITTED").toUpperCase();
  const hasAccount = Boolean(bank?.maskedAccountNumber);

  const rows = hasAccount
    ? [
        { label: "Account Number", value: bank!.maskedAccountNumber! },
        { label: "Account Holder", value: bank?.accountHolderName || NOT_PROVIDED },
        { label: "Bank Name", value: bank?.bankName || NOT_PROVIDED },
        { label: "IFSC Code", value: bank?.ifscCode || NOT_PROVIDED },
      ]
    : [];

  if (!hasAccount || status === "NOT_SUBMITTED") {
    return {
      hasAccount,
      rows,
      statusLabel: "Not submitted",
      tone: "missing",
      payoutNote:
        "No bank account on file, so payouts cannot be sent yet. Your earnings stay pending until a bank account is added and verified. Contact partner support to add one.",
    };
  }
  if (status === "VERIFIED") {
    return {
      hasAccount,
      rows,
      statusLabel: "Verified",
      tone: "verified",
      payoutNote: "Weekly payouts are sent to this account every Monday by IMPS/NEFT.",
    };
  }
  if (status === "REJECTED" || status === "FAILED") {
    return {
      hasAccount,
      rows,
      statusLabel: "Verification failed",
      tone: "problem",
      payoutNote: "This account could not be verified, so payouts are on hold. Contact partner support to update your bank details.",
    };
  }
  return {
    hasAccount,
    rows,
    statusLabel: humanizeStatus(status), // e.g. "Pending", "Under review"
    tone: "pending",
    payoutNote: "Payouts start once this account is verified.",
  };
}

/** A count or measure the server did not send is shown as a dash, never a sample value. */
export function formatMetric(value: number | null | undefined, suffix = ""): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value}${suffix}` : "—";
}

/** "4.8" with a count, or "No ratings yet"; never a default rating. */
export function formatRating(rating?: number | null, reviewCount?: number | null): { value: string; label: string } {
  if (typeof rating !== "number" || !Number.isFinite(rating) || reviewCount === 0) {
    return { value: "—", label: "No ratings yet" };
  }
  // Up to two decimals as sent; never rounded up (4.95 must not become "5.0").
  const value = String(Math.floor(rating * 100) / 100);
  return { value, label: typeof reviewCount === "number" ? `Rating (${reviewCount})` : "Rating" };
}

/**
 * `GET /v1/partner/profile` returns `{ profile, kyc }`. Older payloads (and some
 * test fixtures) are flat. Returns one flat object with `kyc` attached, so the
 * screen reads real partner fields instead of falling back to placeholders.
 */
export function normalizePartnerProfile(data: any): any {
  if (data && typeof data === "object" && data.profile && typeof data.profile === "object") {
    return { ...data.profile, kyc: data.kyc ?? data.profile.kyc };
  }
  return data;
}
