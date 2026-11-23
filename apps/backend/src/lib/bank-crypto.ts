import crypto from "node:crypto";
import type { IBankAccount } from "../models/PartnerKyc.js";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // 96 bits recommended for AES-GCM
const CURRENT_KEY_VERSION = "v1";

export interface EncryptedBankAccountFields {
  accountNumberCiphertext: string;
  accountNumberIv: string;
  accountNumberTag: string;
  accountNumberKeyVersion: string;
  accountNumberFingerprint: string;
  last4: string;
  maskedAccountNumber: string;
}

/**
 * Standard Indian account number masking:
 * Retains the final 4 digits, replacing preceding digits with bullet points (e.g. ••••••••9012).
 */
export function maskAccountNumber(rawNumber: string): string {
  if (!rawNumber) return "••••";
  const cleaned = rawNumber.replace(/\D/g, "");
  if (cleaned.length < 4) return "••••";
  const last4 = cleaned.slice(-4);
  return `••••••••${last4}`;
}

/**
 * Retrieve active 256-bit encryption key and key version identifier.
 * In production, BANK_DATA_KEY or BANK_DATA_KEYS environment variables provide 32-byte keys.
 * In local development and testing, a deterministic fail-safe key is provided.
 */
export function getActiveKey(): { key: Buffer; version: string } {
  const envKey = process.env["BANK_DATA_KEY"] || process.env["BANK_DATA_KEYS"];
  if (envKey) {
    if (envKey.startsWith("{")) {
      try {
        const parsed = JSON.parse(envKey);
        const activeVer = process.env["BANK_DATA_KEY_ACTIVE"] || CURRENT_KEY_VERSION;
        const keyBase64 = parsed[activeVer];
        if (keyBase64) {
          const buf = Buffer.from(keyBase64, "base64");
          if (buf.length === 32) return { key: buf, version: activeVer };
        }
      } catch {
        // Fall through on JSON parse error
      }
    } else {
      const buf = Buffer.from(envKey, "base64");
      if (buf.length === 32) return { key: buf, version: CURRENT_KEY_VERSION };
      const utf8Buf = Buffer.from(envKey, "utf-8");
      if (utf8Buf.length === 32) return { key: utf8Buf, version: CURRENT_KEY_VERSION };
    }
  }

  // Fallback for test / dev environments
  const fallbackSecret = "zoassist-bank-crypto-key-32bytes";
  return { key: Buffer.from(fallbackSecret, "utf-8"), version: CURRENT_KEY_VERSION };
}

/**
 * Retrieve a specific key version for decrypting historical ciphertext.
 */
export function getKeyByVersion(version: string): Buffer {
  const envKey = process.env["BANK_DATA_KEY"] || process.env["BANK_DATA_KEYS"];
  if (envKey && envKey.startsWith("{")) {
    try {
      const parsed = JSON.parse(envKey);
      const keyBase64 = parsed[version];
      if (keyBase64) {
        const buf = Buffer.from(keyBase64, "base64");
        if (buf.length === 32) return buf;
      }
    } catch {
      // Fall through
    }
  }
  return getActiveKey().key;
}

/**
 * HMAC-SHA256 key for generating deterministic account fingerprints.
 * Allows duplicate bank account detection without decrypting stored ciphertexts.
 */
export function getFingerprintKey(): Buffer {
  const envFpKey = process.env["BANK_FINGERPRINT_KEY"];
  if (envFpKey) {
    const buf = Buffer.from(envFpKey, "base64");
    if (buf.length === 32) return buf;
    const utf8Buf = Buffer.from(envFpKey, "utf-8");
    if (utf8Buf.length === 32) return utf8Buf;
  }
  return Buffer.from("zoassist-fingerprint-secret-32by", "utf-8");
}

/**
 * Computes a secure HMAC-SHA256 fingerprint for a normalized bank account number.
 */
export function computeAccountFingerprint(accountNumber: string): string {
  const cleaned = accountNumber.replace(/\D/g, "");
  const hmac = crypto.createHmac("sha256", getFingerprintKey());
  hmac.update(cleaned);
  return hmac.digest("hex");
}

/**
 * Encrypt a bank account number at rest using AES-256-GCM.
 * Additional Authenticated Data (AAD) is cryptographically bound to the partner's UID,
 * guaranteeing that ciphertexts cannot be copied or transposed to another partner account.
 */
export function encryptBankAccount(partnerUid: string, plainAccountNumber: string): EncryptedBankAccountFields {
  if (!partnerUid || typeof partnerUid !== "string") {
    throw new Error("Cannot encrypt bank account without valid partnerUid for AAD binding");
  }
  const cleaned = plainAccountNumber.replace(/\D/g, "");
  if (cleaned.length < 5 || cleaned.length > 20) {
    throw new Error("Invalid bank account number length for encryption");
  }

  const { key, version } = getActiveKey();
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  // Cryptographically bind partnerUid into the authentication tag as AAD
  cipher.setAAD(Buffer.from(partnerUid, "utf-8"));

  let ciphertext = cipher.update(cleaned, "utf-8", "base64");
  ciphertext += cipher.final("base64");
  const tag = cipher.getAuthTag();

  const last4 = cleaned.slice(-4);
  const maskedAccountNumber = maskAccountNumber(cleaned);
  const fingerprint = computeAccountFingerprint(cleaned);

  return {
    accountNumberCiphertext: ciphertext,
    accountNumberIv: iv.toString("base64"),
    accountNumberTag: tag.toString("base64"),
    accountNumberKeyVersion: version,
    accountNumberFingerprint: fingerprint,
    last4,
    maskedAccountNumber,
  };
}

/**
 * Decrypt an encrypted bank account at rest using AES-256-GCM and verify AAD binding.
 * Throws an error if ciphertext has been tampered with or transposed to a different partner UID.
 * Supports dual-read backwards compatibility if only legacy plaintext is present.
 */
export function decryptBankAccount(
  partnerUid: string,
  bank?: IBankAccount | null,
  _auditContext?: { actorUid?: string; actorRole?: string; reason?: string }
): string {
  if (!bank) {
    throw new Error("Bank account record missing");
  }

  // 1. If encrypted ciphertext fields exist, perform authenticated GCM decryption
  if (bank.accountNumberCiphertext && bank.accountNumberIv && bank.accountNumberTag) {
    const key = getKeyByVersion(bank.accountNumberKeyVersion || CURRENT_KEY_VERSION);
    const iv = Buffer.from(bank.accountNumberIv, "base64");
    const tag = Buffer.from(bank.accountNumberTag, "base64");

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    // Enforce AAD binding to partnerUid
    decipher.setAAD(Buffer.from(partnerUid, "utf-8"));

    let plain = decipher.update(bank.accountNumberCiphertext, "base64", "utf-8");
    plain += decipher.final("utf-8");
    return plain;
  }

  // 2. Dual-read fallback: if legacy plaintext exists, return it
  if (bank.accountNumber && bank.accountNumber.trim().length > 0) {
    return bank.accountNumber.trim();
  }

  throw new Error("No encrypted or plaintext bank account number available");
}

/**
 * Dual-read presence check: returns true if either authenticated ciphertext
 * or legacy plaintext is stored.
 */
export function hasBankAccount(bank?: IBankAccount | null): boolean {
  if (!bank) return false;
  const hasEncrypted = Boolean(
    bank.accountNumberCiphertext &&
    bank.accountNumberIv &&
    bank.accountNumberTag
  );
  const hasPlain = Boolean(bank.accountNumber && bank.accountNumber.trim().length > 0);
  return hasEncrypted || hasPlain;
}

/**
 * Safe masked representation derived from last4 or legacy masked string.
 */
export function maskedOf(bank?: IBankAccount | null): string {
  if (!bank) return "••••";
  if (bank.last4) return `••••••••${bank.last4}`;
  if (bank.maskedAccountNumber) return bank.maskedAccountNumber;
  if (bank.accountNumber) return maskAccountNumber(bank.accountNumber);
  return "••••";
}
