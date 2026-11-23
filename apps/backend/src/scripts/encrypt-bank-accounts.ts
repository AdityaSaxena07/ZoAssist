/**
 * Backfill Migration Script: Encrypt Partner Bank Accounts at Rest (AES-256-GCM)
 *
 * Scans all PartnerKyc documents with unencrypted bank account numbers and encrypts them
 * with AES-256-GCM, cryptographically binding partnerUid as AAD.
 *
 * Usage:
 *   npx tsx src/scripts/encrypt-bank-accounts.ts [--dry-run]
 */
import mongoose from "mongoose";
import { connectMongo } from "../lib/mongodb.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { encryptBankAccount, decryptBankAccount } from "../lib/bank-crypto.js";

export interface MigrationSummary {
  dryRun: boolean;
  totalKycDocuments: number;
  eligibleForEncryption: number;
  successfullyEncrypted: number;
  alreadyEncrypted: number;
  failedCount: number;
  failedPartnerUids: string[];
}

export async function runBankAccountEncryptionMigration(options: { dryRun?: boolean } = {}): Promise<MigrationSummary> {
  const isDryRun = options.dryRun ?? process.argv.includes("--dry-run");
  await connectMongo();

  const summary: MigrationSummary = {
    dryRun: isDryRun,
    totalKycDocuments: 0,
    eligibleForEncryption: 0,
    successfullyEncrypted: 0,
    alreadyEncrypted: 0,
    failedCount: 0,
    failedPartnerUids: [],
  };

  const allKycDocs = await PartnerKyc.find({}).lean();
  summary.totalKycDocuments = allKycDocs.length;

  for (const doc of allKycDocs) {
    const bank = doc.bankAccount;
    if (!bank) continue;

    // Check if already encrypted
    if (bank.accountNumberCiphertext && bank.accountNumberIv && bank.accountNumberTag) {
      summary.alreadyEncrypted++;
      continue;
    }

    // Check if plaintext account number is present
    const plainAccountNumber = bank.accountNumber?.trim();
    if (!plainAccountNumber) {
      continue;
    }

    summary.eligibleForEncryption++;

    try {
      // 1. Encrypt with AES-256-GCM and AAD bound to partnerUid
      const encrypted = encryptBankAccount(doc.partnerUid, plainAccountNumber);

      // 2. Perform in-memory round-trip decryption verification
      const decrypted = decryptBankAccount(doc.partnerUid, {
        ...bank,
        ...encrypted,
      });

      if (decrypted !== plainAccountNumber.replace(/\D/g, "")) {
        throw new Error(`Decrypted value does not match original plain text for partner ${doc.partnerUid}`);
      }

      // 3. Persist update if not dry-run
      if (!isDryRun) {
        await PartnerKyc.updateOne(
          { _id: doc._id },
          {
            $set: {
              "bankAccount.accountNumberCiphertext": encrypted.accountNumberCiphertext,
              "bankAccount.accountNumberIv": encrypted.accountNumberIv,
              "bankAccount.accountNumberTag": encrypted.accountNumberTag,
              "bankAccount.accountNumberKeyVersion": encrypted.accountNumberKeyVersion,
              "bankAccount.accountNumberFingerprint": encrypted.accountNumberFingerprint,
              "bankAccount.last4": encrypted.last4,
              "bankAccount.maskedAccountNumber": encrypted.maskedAccountNumber,
            },
          }
        );
      }

      summary.successfullyEncrypted++;
    } catch (err) {
      summary.failedCount++;
      summary.failedPartnerUids.push(doc.partnerUid);
    }
  }

  return summary;
}

// Direct CLI invocation
if (import.meta.url.endsWith(process.argv[1] || "")) {
  const isDryRun = process.argv.includes("--dry-run");
  console.log(`[BANK-ENCRYPTION-MIGRATION] Starting migration (dryRun=${isDryRun})...`);
  runBankAccountEncryptionMigration({ dryRun: isDryRun })
    .then((res) => {
      console.log("[BANK-ENCRYPTION-MIGRATION] Completed successfully:", JSON.stringify(res, null, 2));
      process.exit(res.failedCount > 0 ? 1 : 0);
    })
    .catch((err) => {
      console.error("[BANK-ENCRYPTION-MIGRATION] Fatal migration error:", err);
      process.exit(1);
    });
}
