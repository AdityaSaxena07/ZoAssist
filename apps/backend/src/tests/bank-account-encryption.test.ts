import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../app.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { PartnerProfile } from "../models/Other.js";
import {
  encryptBankAccount,
  decryptBankAccount,
  hasBankAccount,
  maskedOf,
  maskAccountNumber,
  computeAccountFingerprint,
} from "../lib/bank-crypto.js";
import { redactKycForAdmin } from "../routes/admin.js";
import { runBankAccountEncryptionMigration } from "../scripts/encrypt-bank-accounts.js";
import { signSessionToken } from "../lib/jwt-session.js";

describe("TSK-BANK-ENCRYPTION-001: Partner Bank Account Encryption at Rest (AES-256-GCM)", () => {
  let app: ReturnType<typeof createApp>;
  const partnerA = "ptr-bank-test-01";
  const partnerB = "ptr-bank-test-02";
  let tokenA: string;

  beforeAll(async () => {
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    app = createApp();

    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_e2e";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    tokenA = signSessionToken({
      uid: partnerA,
      phone: "+919800000011",
      role: "PARTNER",
      displayName: "Bank Test Partner A",
    });
  });

  afterAll(async () => {
    await PartnerKyc.deleteMany({ partnerUid: { $in: [partnerA, partnerB] } });
    await PartnerProfile.deleteMany({ uid: { $in: [partnerA, partnerB] } });
  });

  beforeEach(async () => {
    await PartnerKyc.deleteMany({ partnerUid: { $in: [partnerA, partnerB] } });
    await PartnerProfile.deleteMany({ uid: { $in: [partnerA, partnerB] } });

    await PartnerProfile.create({
      uid: partnerA,
      fullName: "Specialist A",
      phone: "+919800000011",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      isOnline: false,
    });
  });

  describe("1. AES-256-GCM Encryption, Masking & Fingerprint Primitives", () => {
    it("encrypts and decrypts valid bank account number with exact roundtrip fidelity", () => {
      const rawNumber = "12345678901234";
      const encrypted = encryptBankAccount(partnerA, rawNumber);

      expect(encrypted.accountNumberCiphertext).toBeDefined();
      expect(encrypted.accountNumberIv).toBeDefined();
      expect(encrypted.accountNumberTag).toBeDefined();
      expect(encrypted.accountNumberKeyVersion).toBe("v1");
      expect(encrypted.last4).toBe("1234");
      expect(encrypted.maskedAccountNumber).toBe("••••••••1234");

      const decrypted = decryptBankAccount(partnerA, {
        verificationStatus: "PENDING",
        ...encrypted,
      });

      expect(decrypted).toBe(rawNumber);
    });

    it("uses non-repeating cryptographically random IVs across repeated encryptions of same number", () => {
      const rawNumber = "98765432109876";
      const enc1 = encryptBankAccount(partnerA, rawNumber);
      const enc2 = encryptBankAccount(partnerA, rawNumber);

      expect(enc1.accountNumberIv).not.toBe(enc2.accountNumberIv);
      expect(enc1.accountNumberCiphertext).not.toBe(enc2.accountNumberCiphertext);
      expect(enc1.accountNumberTag).not.toBe(enc2.accountNumberTag);

      // But both decrypt to the exact same number
      expect(decryptBankAccount(partnerA, { verificationStatus: "PENDING", ...enc1 })).toBe(rawNumber);
      expect(decryptBankAccount(partnerA, { verificationStatus: "PENDING", ...enc2 })).toBe(rawNumber);
    });

    it("generates deterministic HMAC-SHA256 account fingerprints for duplicate detection without decrypting", () => {
      const rawNumber = "50100987654321";
      const fp1 = computeAccountFingerprint(rawNumber);
      const fp2 = computeAccountFingerprint("50100-98765-4321"); // With hyphens/spaces
      const fpOther = computeAccountFingerprint("50100987654322");

      expect(fp1).toBe(fp2);
      expect(fp1).not.toBe(fpOther);
      expect(fp1).toMatch(/^[a-f0-9]{64}$/);
    });

    it("formats Indian masked account number consistently retaining only last 4 digits", () => {
      expect(maskAccountNumber("123456789012")).toBe("••••••••9012");
      expect(maskAccountNumber("5544")).toBe("••••••••5544");
      expect(maskAccountNumber("")).toBe("••••");
    });
  });

  describe("2. Adversarial Security: AAD Transposition & Tampering Defense", () => {
    it("fails decryption when ciphertext from Partner A is transposed to Partner B (AAD mismatch)", () => {
      const rawNumber = "99887766554433";
      const encryptedA = encryptBankAccount(partnerA, rawNumber);

      // Attempting to decrypt Partner A's ciphertext using Partner B's UID MUST fail
      expect(() => {
        decryptBankAccount(partnerB, {
          verificationStatus: "PENDING",
          ...encryptedA,
        });
      }).toThrow(/Unsupported state or unable to authenticate data/i);
    });

    it("fails decryption if ciphertext bytes are tampered with (GCM authentication check)", () => {
      const rawNumber = "99887766554433";
      const encrypted = encryptBankAccount(partnerA, rawNumber);

      // Flip byte in base64 ciphertext
      const buf = Buffer.from(encrypted.accountNumberCiphertext, "base64");
      buf[0] = (buf[0]! ^ 0xff);
      const tamperedCiphertext = buf.toString("base64");

      expect(() => {
        decryptBankAccount(partnerA, {
          verificationStatus: "PENDING",
          ...encrypted,
          accountNumberCiphertext: tamperedCiphertext,
        });
      }).toThrow(/Unsupported state or unable to authenticate data/i);
    });

    it("fails decryption if auth tag is tampered with", () => {
      const rawNumber = "99887766554433";
      const encrypted = encryptBankAccount(partnerA, rawNumber);

      const buf = Buffer.from(encrypted.accountNumberTag, "base64");
      buf[0] = (buf[0]! ^ 0xff);
      const tamperedTag = buf.toString("base64");

      expect(() => {
        decryptBankAccount(partnerA, {
          verificationStatus: "PENDING",
          ...encrypted,
          accountNumberTag: tamperedTag,
        });
      }).toThrow(/Unsupported state or unable to authenticate data/i);
    });
  });

  describe("3. Dual-Read Backward Compatibility Across Migration Phases", () => {
    it("supports legacy unencrypted document (Phase 0/1)", () => {
      const legacyBank = {
        accountNumber: "112233445566",
        maskedAccountNumber: "••••••••5566",
        ifscCode: "HDFC0001234",
        verificationStatus: "PENDING" as const,
      };

      expect(hasBankAccount(legacyBank)).toBe(true);
      expect(maskedOf(legacyBank)).toBe("••••••••5566");
      expect(decryptBankAccount(partnerA, legacyBank)).toBe("112233445566");
    });

    it("supports dual-written document (Phase 1/2)", () => {
      const rawNumber = "112233445566";
      const enc = encryptBankAccount(partnerA, rawNumber);
      const dualBank = {
        accountNumber: rawNumber,
        ...enc,
        verificationStatus: "PENDING" as const,
      };

      expect(hasBankAccount(dualBank)).toBe(true);
      expect(maskedOf(dualBank)).toBe("••••••••5566");
      expect(decryptBankAccount(partnerA, dualBank)).toBe(rawNumber);
    });

    it("supports post-purge ciphertext-only document (Phase 4/5)", () => {
      const rawNumber = "112233445566";
      const enc = encryptBankAccount(partnerA, rawNumber);
      const purgedBank = {
        accountNumber: null,
        ...enc,
        verificationStatus: "PENDING" as const,
      };

      expect(hasBankAccount(purgedBank)).toBe(true);
      expect(maskedOf(purgedBank)).toBe("••••••••5566");
      expect(decryptBankAccount(partnerA, purgedBank)).toBe(rawNumber);
    });
  });

  describe("4. API Leak Prevention & Admin Redaction", () => {
    it("POST /v1/partner/kyc/bank-account encrypts at rest and returns masked value only", async () => {
      const rawAccount = "987654321098";
      const res = await request(app)
        .post("/v1/partner/kyc/bank-account")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          accountNumber: rawAccount,
          ifscCode: "SBIN0001234",
          accountHolderName: "Specialist One",
          bankName: "State Bank of India",
        });

      expect(res.status).toBe(200);
      expect(res.body.data.maskedAccountNumber).toBe("••••••••1098");
      // Never echoes raw number or crypto fields
      expect(res.body.data.accountNumber).toBeUndefined();
      expect(res.body.data.accountNumberCiphertext).toBeUndefined();
      expect(res.body.data.accountNumberTag).toBeUndefined();

      // Verify in MongoDB that ciphertext and fingerprint were persisted
      const kycInDb = await PartnerKyc.findOne({ partnerUid: partnerA }).lean();
      expect(kycInDb?.bankAccount?.accountNumberCiphertext).toBeDefined();
      expect(kycInDb?.bankAccount?.accountNumberIv).toBeDefined();
      expect(kycInDb?.bankAccount?.accountNumberTag).toBeDefined();
      expect(kycInDb?.bankAccount?.accountNumberFingerprint).toBe(computeAccountFingerprint(rawAccount));

      // In-memory decryption works
      const decrypted = decryptBankAccount(partnerA, kycInDb?.bankAccount);
      expect(decrypted).toBe(rawAccount);
    });

    it("redactKycForAdmin strictly removes ciphertext, IV, tag and fingerprint from admin views", () => {
      const rawAccount = "50100987654321";
      const enc = encryptBankAccount(partnerA, rawAccount);

      const kycDoc = {
        partnerUid: partnerA,
        bankAccount: {
          accountNumber: rawAccount,
          ifscCode: "HDFC0001234",
          ...enc,
        },
        documents: [],
      };

      const redacted = redactKycForAdmin(kycDoc);

      expect(redacted.bankAccount.accountNumber).toBeUndefined();
      expect(redacted.bankAccount.accountNumberCiphertext).toBeUndefined();
      expect(redacted.bankAccount.accountNumberIv).toBeUndefined();
      expect(redacted.bankAccount.accountNumberTag).toBeUndefined();
      expect(redacted.bankAccount.accountNumberFingerprint).toBeUndefined();
      expect(redacted.bankAccount.accountNumberKeyVersion).toBeUndefined();
      expect(redacted.bankAccount.maskedAccountNumber).toBe("••••••••4321");
    });
  });

  describe("5. Backfill Migration Script", () => {
    it("encrypts legacy plaintext bank accounts with round-trip validation and is idempotent", async () => {
      // Seed a legacy unencrypted KYC document
      const legacyAccount = "302010908070";
      await PartnerKyc.create({
        partnerUid: partnerB,
        bankAccount: {
          accountNumber: legacyAccount,
          maskedAccountNumber: "••••••••8070",
          ifscCode: "ICIC0001234",
          verificationStatus: "PENDING",
        },
        onboardingStep: "VERIFICATION_IN_PROGRESS",
      });

      // 1. Dry run
      const dryRunRes = await runBankAccountEncryptionMigration({ dryRun: true });
      expect(dryRunRes.dryRun).toBe(true);
      expect(dryRunRes.eligibleForEncryption).toBeGreaterThanOrEqual(1);
      expect(dryRunRes.failedCount).toBe(0);

      // Verify DB was NOT modified during dry run
      const checkDry = await PartnerKyc.findOne({ partnerUid: partnerB }).lean();
      expect(checkDry?.bankAccount?.accountNumberCiphertext ?? null).toBeNull();

      // 2. Real migration
      const migrationRes = await runBankAccountEncryptionMigration({ dryRun: false });
      expect(migrationRes.dryRun).toBe(false);
      expect(migrationRes.successfullyEncrypted).toBeGreaterThanOrEqual(1);
      expect(migrationRes.failedCount).toBe(0);

      // Verify DB now contains valid ciphertext and fingerprint
      const updated = await PartnerKyc.findOne({ partnerUid: partnerB }).lean();
      expect(updated?.bankAccount?.accountNumberCiphertext).toBeDefined();
      expect(updated?.bankAccount?.accountNumberFingerprint).toBe(computeAccountFingerprint(legacyAccount));

      // Decrypt to confirm roundtrip fidelity
      const decrypted = decryptBankAccount(partnerB, updated?.bankAccount);
      expect(decrypted).toBe(legacyAccount);

      // 3. Second run is idempotent (0 eligible, record counted as already encrypted)
      const secondRunRes = await runBankAccountEncryptionMigration({ dryRun: false });
      expect(secondRunRes.eligibleForEncryption).toBe(0);
      expect(secondRunRes.alreadyEncrypted).toBeGreaterThanOrEqual(1);
    });
  });
});
