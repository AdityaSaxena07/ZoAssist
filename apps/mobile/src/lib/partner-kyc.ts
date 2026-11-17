import { api, getEffectivePartnerToken } from "./api";

/**
 * Worker bank-account submission for payouts, using the existing endpoint
 * POST /v1/partner/kyc/bank-account (backend routes/partner.ts, schema
 * bankAccountSubmissionSchema). Client checks mirror the server's rules so most
 * mistakes are caught before sending; the server remains the authority.
 * Submitting never verifies an account: the server sets PENDING until an admin
 * verifies it.
 */

export interface BankForm {
  accountHolderName: string;
  accountNumber: string;
  confirmAccountNumber: string;
  ifscCode: string;
  bankName: string;
  branchName: string;
}

export type BankFormErrors = Partial<Record<keyof BankForm, string>>;

const ACCOUNT_NUMBER = /^\d{9,18}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export function normalizeIfsc(value: string): string {
  return value.trim().toUpperCase();
}

/** Field errors for the form; empty object when it can be submitted. */
export function validateBankForm(form: BankForm): BankFormErrors {
  const errors: BankFormErrors = {};
  if (!form.accountHolderName.trim()) errors.accountHolderName = "Enter the name on the bank account.";
  const account = form.accountNumber.trim();
  if (!ACCOUNT_NUMBER.test(account)) errors.accountNumber = "Account number must be 9 to 18 digits.";
  if (!errors.accountNumber && form.confirmAccountNumber.trim() !== account) {
    errors.confirmAccountNumber = "Account numbers do not match.";
  }
  if (!IFSC.test(normalizeIfsc(form.ifscCode))) {
    errors.ifscCode = "IFSC must be 11 characters, like HDFC0001234 (fifth character is zero).";
  }
  if (!form.bankName.trim()) errors.bankName = "Enter the bank name.";
  return errors;
}

export interface SubmittedBankAccount {
  maskedAccountNumber: string;
  ifscCode: string;
  accountHolderName: string;
  bankName: string;
  branchName: string | null;
  verificationStatus: string;
  submittedAt?: string;
}

/** Sends the form to the server; the full account number is never kept by the app. */
export async function submitBankAccount(form: BankForm): Promise<SubmittedBankAccount> {
  const body = {
    accountHolderName: form.accountHolderName.trim(),
    accountNumber: form.accountNumber.trim(),
    ifscCode: normalizeIfsc(form.ifscCode),
    bankName: form.bankName.trim(),
    ...(form.branchName.trim() ? { branchName: form.branchName.trim() } : {}),
  };
  const res = await api.post<{ data: SubmittedBankAccount }>(
    "/partner/kyc/bank-account",
    body,
    getEffectivePartnerToken() || undefined,
  );
  return res.data;
}
