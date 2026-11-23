import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  maskAccountNumber,
  encryptBankAccount,
  decryptBankAccount,
  hasBankAccount,
  maskedOf,
  computeAccountFingerprint,
  getActiveKey,
  getKeyByVersion,
} from "../lib/bank-crypto.js";
import type { IBankAccount } from "../models/PartnerKyc.js";

describe("TSK-BANK-CRYPTO-001: Partner Bank Account Encryption at Rest (AES-256-GCM)", () => {
  const PARTNER_A = "ptr-crypto-alice-001";
  const PARTNER_B = "ptr-crypto-bob-002";
  const ACCOUNT_NUM_1 = "50100234567890"; // 14 digits
  const ACCOUNT_NUM_2 = "9876543210123456"; // 16 digits

  describe("1. Key Retrieval & Configuration", () => {
    it("retrieves a 256-bit (32-byte) active key and version string", () => {
      const { key, version } = getActiveKey();
      expect(key).toBeInstanceOf(Buffer);
      expect(key.length).toBe(32);
      expect(version).toBeTruthy();
    });

    it("retrieves versioned key by version tag", () => {
      const keyV1 = getKeyByVersion("v1");
      expect(keyV1).toBeInstanceOf(Buffer);
      expect(keyV1.length).toBe(32);
    });
  });

  describe("2. AES-256-GCM Authenticated Encryption & Decryption", () => {
    it("encrypts plaintext account number into AES-256-GCM ciphertext, IV, tag, last4, and fingerprint", () => {
      const encrypted = encryptBankAccount(PARTNER_A, ACCOUNT_NUM_1);

      expect(encrypted.accountNumberCiphertext).toBeTruthy();
      expect(encrypted.accountNumberIv).toBeTruthy();
      expect(encrypted.accountNumberTag).toBeTruthy();
      expect(encrypted.accountNumberKeyVersion).toBe("v1");
      expect(encrypted.last4).toBe("7890");
      expect(encrypted.maskedAccountNumber).toBe("••••••••7890");
      expect(encrypted.accountNumberFingerprint).toBeTruthy();

      // Verify IV is 12 bytes base64-encoded
      const ivBuf = Buffer.from(encrypted.accountNumberIv, "base64");
      expect(ivBuf.length).toBe(12);

      // Verify Auth Tag is 16 bytes base64-encoded
      const tagBuf = Buffer.from(encrypted.accountNumberTag, "base64");
      expect(tagBuf.length).toBe(16);
    });

    it("round-trip decrypts ciphertext back to exact original account number", () => {
      const encrypted = encryptBankAccount(PARTNER_A, ACCOUNT_NUM_1);
      const bankRecord: IBankAccount = {
        ...encrypted,
        verificationStatus: "PENDING",
      };

      const decrypted = decryptBankAccount(PARTNER_A, bankRecord);
      expect(decrypted).toBe(ACCOUNT_NUM_1);
    });

    it("handles accounts with spaces or hyphens by normalizing digits", () => {
      const formatted = "5010-0234 5678-90";
      const encrypted = encryptBankAccount(PARTNER_A, formatted);
      const bankRecord: IBankAccount = {
        ...encrypted,
        verificationStatus: "PENDING",
      };

      const decrypted = decryptBankAccount(PARTNER_A, bankRecord);
      expect(decrypted).toBe(ACCOUNT_NUM_1);
      expect(encrypted.last4).toBe("7890");
    });

    it("rejects invalid account number lengths (<5 or >20 digits)", () => {
      expect(() => encryptBankAccount(PARTNER_A, "123")).toThrow("Invalid bank account number length");
      expect(() => encryptBankAccount(PARTNER_A, "12345678901234567890123")).toThrow("Invalid bank account number length");
    });
  });

  describe("3. AAD Cryptographic Binding & Anti-Transposition Invariant", () => {
    it("fails decryption if ciphertext is transposed to a different partnerUid", () => {
      // Encrypted under PARTNER_A's UID
      const encrypted = encryptBankAccount(PARTNER_A, ACCOUNT_NUM_1);
      const stolenRecord: IBankAccount = {
        ...encrypted,
        verificationStatus: "PENDING",
      };

      // Attacker attempts to decrypt under PARTNER_B's session
      expect(() => decryptBankAccount(PARTNER_B, stolenRecord)).toThrow();
    });

    it("refuses encryption without a valid partnerUid", () => {
      expect(() => encryptBankAccount("", ACCOUNT_NUM_1)).toThrow("Cannot encrypt bank account without valid partnerUid");
      expect(() => encryptBankAccount(null as any, ACCOUNT_NUM_1)).toThrow("Cannot encrypt bank account without valid partnerUid");
    });
  });

  describe("4. Tamper Resistance & Authentication Tag Verification", () => {
    it("fails decryption if ciphertext payload is modified (bit-flipping attack)", () => {
      const encrypted = encryptBankAccount(PARTNER_A, ACCOUNT_NUM_1);
      const tamperedCiphertext = Buffer.from(encrypted.accountNumberCiphertext, "base64");
      const b0 = tamperedCiphertext[0] ?? 0;
      tamperedCiphertext[0] = b0 ^ 0x01; // flip 1 bit

      const tamperedRecord: IBankAccount = {
        ...encrypted,
        accountNumberCiphertext: tamperedCiphertext.toString("base64"),
        verificationStatus: "PENDING",
      };

      expect(() => decryptBankAccount(PARTNER_A, tamperedRecord)).toThrow();
    });

    it("fails decryption if authentication tag is corrupted", () => {
      const encrypted = encryptBankAccount(PARTNER_A, ACCOUNT_NUM_1);
      const corruptedTag = Buffer.from(encrypted.accountNumberTag, "base64");
      const t0 = corruptedTag[0] ?? 0;
      corruptedTag[0] = t0 ^ 0xff;

      const tamperedRecord: IBankAccount = {
        ...encrypted,
        accountNumberTag: corruptedTag.toString("base64"),
        verificationStatus: "PENDING",
      };

      expect(() => decryptBankAccount(PARTNER_A, tamperedRecord)).toThrow();
    });

    it("fails decryption if IV is corrupted", () => {
      const encrypted = encryptBankAccount(PARTNER_A, ACCOUNT_NUM_1);
      const corruptedIv = Buffer.from(encrypted.accountNumberIv, "base64");
      const iv0 = corruptedIv[0] ?? 0;
      corruptedIv[0] = iv0 ^ 0x55;

      const tamperedRecord: IBankAccount = {
        ...encrypted,
        accountNumberIv: corruptedIv.toString("base64"),
        verificationStatus: "PENDING",
      };

      expect(() => decryptBankAccount(PARTNER_A, tamperedRecord)).toThrow();
    });
  });

  describe("5. Deterministic Fingerprinting (Duplicate Account Detection)", () => {
    it("produces identical fingerprints for the same account number across different partners", () => {
      const fpA = computeAccountFingerprint(ACCOUNT_NUM_1);
      const fpB = computeAccountFingerprint(ACCOUNT_NUM_1);
      expect(fpA).toBe(fpB);
      expect(typeof fpA).toBe("string");
      expect(fpA.length).toBe(64); // SHA-256 hex string
    });

    it("produces different fingerprints for different account numbers", () => {
      const fp1 = computeAccountFingerprint(ACCOUNT_NUM_1);
      const fp2 = computeAccountFingerprint(ACCOUNT_NUM_2);
      expect(fp1).not.toBe(fp2);
    });

    it("normalizes formatting characters before computing fingerprint", () => {
      const fpRaw = computeAccountFingerprint("50100234567890");
      const fpFormatted = computeAccountFingerprint("5010 0234 5678-90");
      expect(fpRaw).toBe(fpFormatted);
    });
  });

  describe("6. Masking & Presence Helpers", () => {
    it("masks Indian bank account numbers retaining only the last 4 digits", () => {
      expect(maskAccountNumber("50100234567890")).toBe("••••••••7890");
      expect(maskAccountNumber("1234567890123456")).toBe("••••••••3456");
      expect(maskAccountNumber("123")).toBe("••••");
      expect(maskAccountNumber("")).toBe("••••");
    });

    it("maskedOf derives masked representation from last4, maskedAccountNumber, or fallback", () => {
      expect(maskedOf({ last4: "9876", verificationStatus: "PENDING" })).toBe("••••••••9876");
      expect(maskedOf({ maskedAccountNumber: "••••••••1122", verificationStatus: "PENDING" })).toBe("••••••••1122");
      expect(maskedOf({ accountNumber: "1234567890", verificationStatus: "PENDING" })).toBe("••••••••7890");
      expect(maskedOf(null)).toBe("••••");
      expect(maskedOf({} as any)).toBe("••••");
    });

    it("hasBankAccount detects encrypted or legacy plaintext records accurately", () => {
      expect(hasBankAccount(null)).toBe(false);
      expect(hasBankAccount({} as any)).toBe(false);
      expect(hasBankAccount({ verificationStatus: "NOT_SUBMITTED" })).toBe(false);

      // Encrypted record
      expect(
        hasBankAccount({
          accountNumberCiphertext: "c",
          accountNumberIv: "iv",
          accountNumberTag: "tag",
          verificationStatus: "PENDING",
        })
      ).toBe(true);

      // Legacy plaintext record
      expect(
        hasBankAccount({
          accountNumber: "50100234567890",
          verificationStatus: "PENDING",
        })
      ).toBe(true);
    });
  });

  describe("7. Dual-Read Backwards Compatibility", () => {
    it("decrypts legacy record containing only plaintext accountNumber", () => {
      const legacyRecord: IBankAccount = {
        accountNumber: "12345678901234",
        maskedAccountNumber: "••••••••1234",
        ifscCode: "HDFC0000123",
        verificationStatus: "VERIFIED",
      };

      const plain = decryptBankAccount(PARTNER_A, legacyRecord);
      expect(plain).toBe("12345678901234");
    });

    it("prioritizes encrypted ciphertext over legacy plaintext when both exist", () => {
      const encrypted = encryptBankAccount(PARTNER_A, ACCOUNT_NUM_1);
      const hybridRecord: IBankAccount = {
        ...encrypted,
        accountNumber: "99999999999999", // Different plaintext
        verificationStatus: "PENDING",
      };

      // Decryption must decrypt the ciphertext (recovering ACCOUNT_NUM_1), not read plaintext
      const plain = decryptBankAccount(PARTNER_A, hybridRecord);
      expect(plain).toBe(ACCOUNT_NUM_1);
    });

    it("throws error when record has neither ciphertext nor plaintext", () => {
      expect(() => decryptBankAccount(PARTNER_A, null)).toThrow("Bank account record missing");
      expect(() =>
        decryptBankAccount(PARTNER_A, { verificationStatus: "NOT_SUBMITTED" })
      ).toThrow("No encrypted or plaintext bank account number available");
    });
  });
});
