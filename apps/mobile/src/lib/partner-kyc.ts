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

// ─── Document Upload & Verification ──────────────────────────────────────────

export type KycDocumentType = "AADHAAR" | "PAN" | "DRIVING_LICENSE" | "POLICE_VERIFICATION";

export interface KycDocumentForm {
  documentType: KycDocumentType;
  documentNumber: string;
  documentUrl?: string | undefined;
}

export type KycDocumentErrors = Partial<Record<keyof KycDocumentForm, string>>;

export interface SubmittedKycDocument {
  documentType: KycDocumentType;
  documentNumber: string;
  documentUrl?: string | undefined;
  verificationStatus: "PENDING_VERIFICATION" | "VERIFIED" | "REJECTED";
  rejectionReason?: string | null | undefined;
  submittedAt?: string | undefined;
  verifiedAt?: string | null | undefined;
}

export interface FinalizeKycResult {
  partnerUid: string;
  verificationStatus: string;
  onboardingStep: string;
  message: string;
}

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const AADHAAR_REGEX = /^\d{12}$/;

/** Validates government document input before network transmission. */
export function validateDocumentForm(form: KycDocumentForm): KycDocumentErrors {
  const errors: KycDocumentErrors = {};
  const num = form.documentNumber.trim().toUpperCase();

  if (!num) {
    errors.documentNumber = "Enter document or reference number.";
    return errors;
  }

  if (form.documentType === "PAN") {
    if (!PAN_REGEX.test(num)) {
      errors.documentNumber = "Invalid PAN. Expected format: ABCDE1234F";
    }
  } else if (form.documentType === "AADHAAR") {
    if (!AADHAAR_REGEX.test(num.replace(/\s+/g, ""))) {
      errors.documentNumber = "Invalid Aadhaar. Expected exactly 12 numeric digits.";
    }
  } else if (form.documentType === "DRIVING_LICENSE") {
    if (num.length < 8) {
      errors.documentNumber = "Driving license number must be at least 8 characters.";
    }
  } else if (form.documentType === "POLICE_VERIFICATION") {
    if (num.length < 4) {
      errors.documentNumber = "Certificate/acknowledgement number must be at least 4 characters.";
    }
  }

  return errors;
}

/** Submits an identity document for verification via POST /v1/partner/kyc/documents */
export async function submitKycDocument(form: KycDocumentForm): Promise<SubmittedKycDocument[]> {
  const cleanNumber = form.documentType === "AADHAAR"
    ? form.documentNumber.replace(/\s+/g, "")
    : form.documentNumber.trim().toUpperCase();

  const body = {
    documentType: form.documentType,
    documentNumber: cleanNumber,
    documentUrl: form.documentUrl?.trim() || "https://zoassist.in/docs/placeholder.jpg",
  };

  const res = await api.post<{ data: SubmittedKycDocument[] }>(
    "/partner/kyc/documents",
    body,
    getEffectivePartnerToken() || undefined,
  );
  return res.data;
}

/** Finalizes and submits the full KYC application for admin review via POST /v1/partner/kyc/submit */
export async function finalizeKycSubmission(): Promise<FinalizeKycResult> {
  const res = await api.post<{ data: FinalizeKycResult }>(
    "/partner/kyc/submit",
    {},
    getEffectivePartnerToken() || undefined,
  );
  return res.data;
}

