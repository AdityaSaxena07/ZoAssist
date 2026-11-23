import { Schema, model, type Document } from "mongoose";

export type BankVerificationStatus = "NOT_SUBMITTED" | "PENDING" | "VERIFIED" | "REJECTED";

export type DocumentType =
  | "AADHAAR"
  | "PAN"
  | "DRIVING_LICENSE"
  | "VOTER_ID"
  | "POLICE_VERIFICATION";

export type DocVerificationStatus = "PENDING_VERIFICATION" | "VERIFIED" | "REJECTED";

export type BackgroundCheckStatus = "NOT_SUBMITTED" | "PENDING" | "CLEARED" | "REJECTED";

export type OnboardingStep =
  | "PROFILE_DETAILS"
  | "DOCUMENTS_PENDING"
  | "BANK_PENDING"
  | "VERIFICATION_IN_PROGRESS"
  | "ONBOARDED";

export interface IBankAccount {
  accountNumber?: string | null;
  accountNumberCiphertext?: string | null;
  accountNumberIv?: string | null;
  accountNumberTag?: string | null;
  accountNumberKeyVersion?: string | null;
  accountNumberFingerprint?: string | null;
  last4?: string | null;
  maskedAccountNumber?: string | null;
  ifscCode?: string | null;
  accountHolderName?: string | null;
  bankName?: string | null;
  branchName?: string | null;
  verificationStatus: BankVerificationStatus;
  rejectionReason?: string | null;
  submittedAt?: Date | null;
  verifiedAt?: Date | null;
  verifiedBy?: string | null;
}

export interface IKycDocument {
  documentType: DocumentType;
  documentNumber: string;
  documentUrl: string;
  verificationStatus: DocVerificationStatus;
  rejectionReason?: string | null;
  submittedAt: Date;
  verifiedAt?: Date | null;
  verifiedBy?: string | null;
}

export interface IBackgroundCheck {
  status: BackgroundCheckStatus;
  policeVerificationStatus: BackgroundCheckStatus;
  agencyName?: string | null;
  reportUrl?: string | null;
  verifiedAt?: Date | null;
  verifiedBy?: string | null;
  notes?: string | null;
}

export interface IKycAuditTrailEntry {
  action: string;
  actorUid: string;
  actorRole: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  timestamp: Date;
  notes?: string | null;
}

export interface IPartnerKyc extends Document {
  partnerUid: string;
  bankAccount: IBankAccount;
  documents: IKycDocument[];
  backgroundCheck: IBackgroundCheck;
  onboardingStep: OnboardingStep;
  auditTrail: IKycAuditTrailEntry[];
  createdAt: Date;
  updatedAt: Date;
}

import { maskAccountNumber } from "../lib/bank-crypto.js";
export { maskAccountNumber };

const bankAccountSchema = new Schema<IBankAccount>(
  {
    accountNumber: { type: String, default: null },
    accountNumberCiphertext: { type: String, default: null },
    accountNumberIv: { type: String, default: null },
    accountNumberTag: { type: String, default: null },
    accountNumberKeyVersion: { type: String, default: null },
    accountNumberFingerprint: { type: String, default: null, index: true },
    last4: { type: String, default: null },
    maskedAccountNumber: { type: String, default: null },
    ifscCode: { type: String, default: null },
    accountHolderName: { type: String, default: null },
    bankName: { type: String, default: null },
    branchName: { type: String, default: null },
    verificationStatus: {
      type: String,
      enum: ["NOT_SUBMITTED", "PENDING", "VERIFIED", "REJECTED"],
      default: "NOT_SUBMITTED",
    },
    rejectionReason: { type: String, default: null },
    submittedAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null },
    verifiedBy: { type: String, default: null },
  },
  { _id: false },
);

const kycDocumentSchema = new Schema<IKycDocument>(
  {
    documentType: {
      type: String,
      enum: ["AADHAAR", "PAN", "DRIVING_LICENSE", "VOTER_ID", "POLICE_VERIFICATION"],
      required: true,
    },
    documentNumber: { type: String, required: true },
    documentUrl: { type: String, required: true },
    verificationStatus: {
      type: String,
      enum: ["PENDING_VERIFICATION", "VERIFIED", "REJECTED"],
      default: "PENDING_VERIFICATION",
    },
    rejectionReason: { type: String, default: null },
    submittedAt: { type: Date, default: Date.now },
    verifiedAt: { type: Date, default: null },
    verifiedBy: { type: String, default: null },
  },
  { _id: false },
);

const backgroundCheckSchema = new Schema<IBackgroundCheck>(
  {
    status: {
      type: String,
      enum: ["NOT_SUBMITTED", "PENDING", "CLEARED", "REJECTED"],
      default: "NOT_SUBMITTED",
    },
    policeVerificationStatus: {
      type: String,
      enum: ["NOT_SUBMITTED", "PENDING", "CLEARED", "REJECTED"],
      default: "NOT_SUBMITTED",
    },
    agencyName: { type: String, default: null },
    reportUrl: { type: String, default: null },
    verifiedAt: { type: Date, default: null },
    verifiedBy: { type: String, default: null },
    notes: { type: String, default: null },
  },
  { _id: false },
);

const auditTrailEntrySchema = new Schema<IKycAuditTrailEntry>(
  {
    action: { type: String, required: true },
    actorUid: { type: String, required: true },
    actorRole: { type: String, required: true },
    fromStatus: { type: String, default: null },
    toStatus: { type: String, default: null },
    timestamp: { type: Date, default: Date.now },
    notes: { type: String, default: null },
  },
  { _id: false },
);

const partnerKycSchema = new Schema<IPartnerKyc>(
  {
    partnerUid: { type: String, required: true, unique: true, index: true },
    bankAccount: { type: bankAccountSchema, default: () => ({ verificationStatus: "NOT_SUBMITTED" }) },
    documents: { type: [kycDocumentSchema], default: [] },
    backgroundCheck: {
      type: backgroundCheckSchema,
      default: () => ({ status: "NOT_SUBMITTED", policeVerificationStatus: "NOT_SUBMITTED" }),
    },
    onboardingStep: {
      type: String,
      enum: ["PROFILE_DETAILS", "DOCUMENTS_PENDING", "BANK_PENDING", "VERIFICATION_IN_PROGRESS", "ONBOARDED"],
      default: "PROFILE_DETAILS",
    },
    auditTrail: { type: [auditTrailEntrySchema], default: [] },
  },
  { timestamps: true },
);

export const PartnerKyc = model<IPartnerKyc>("PartnerKyc", partnerKycSchema);
