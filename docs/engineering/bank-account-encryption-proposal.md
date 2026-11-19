# Proposal: Encrypt partner bank account numbers at rest

**Status:** Proposed. Not implemented. It needs Product Owner and backend-owner approval.
**Author:** Claude Code (temporary admin owner), 19 Nov 2026.
**Scope:** `PartnerKyc.bankAccount.accountNumber`.

## Current state (verified 19 Nov 2026)

**Where the plaintext is written and read:**

| Location | What happens |
|---|---|
| `routes/partner.ts:406-420` | Worker KYC submission. The full number is written to `PartnerKyc.bankAccount.accountNumber` in plaintext, next to `maskedAccountNumber`. |
| `routes/partner.ts:306` | The worker's KYC view. Shows only the masked form. |
| `routes/partner.ts:598` | Go-online eligibility. Checks only that a number exists. |
| `routes/admin.ts:2224` | Admin bank verification. Checks only that a number exists. |

**Before Phase C:** `GET /v1/admin/partners/:uid/kyc` returned the whole KYC document, plaintext number included, to the admin browser. Phase C redacts it (`redactKycForAdmin`). The admin console now receives masked values only.

**Data:** the local `zoassist` database has 0 KYC documents with a stored account number. No production data was inspected.

**What needs the full number:** no current feature. Payouts are settled manually by UTR, and payout records store only `bankAccountMasked`. A future automated payout integration (for example RazorpayX fund-account creation) is the only planned reader.

## Proposed design

1. **Encryption:** AES-256-GCM application-level envelope encryption, using `node:crypto`. No new dependency.
2. **Key:**
   - Production: a 32-byte data key from the deployment secret store (`BANK_DATA_KEY`, base64) or a KMS-unwrapped key.
   - Dev and test: a random key. Production boot fails closed if the key is missing. `env-validator.ts` already has this pattern.
3. **New fields on `bankAccount`:**
   - `accountNumberCiphertext`
   - `accountNumberIv` (12 bytes)
   - `accountNumberTag`
   - `accountNumberKeyVersion`
   - `accountNumberFingerprint`: an HMAC-SHA256 keyed with a separate secret. It supports duplicate-account detection without decrypting.
   - `last4`
4. **Access:**
   - Writes go through one helper, `encryptBankAccount()`, in a new `lib/bank-crypto.ts`.
   - Reads that need plaintext (only the future payout integration) use `decryptBankAccount()`. Each such read writes an audit log entry.
   - Every other reader uses `last4` or `maskedAccountNumber`.
5. **Logging:** never log plaintext or ciphertext. Add a test that serialises every admin and partner response and asserts that no 9 to 18 digit run matches a fixture account number.

## Migration plan (safe and reversible)

1. **Dual-write release:** new submissions write both plaintext and the encrypted fields. Reads stay unchanged. Deploy and verify.
2. **Backfill script** (`scripts/encrypt-bank-accounts.ts`):
   - Supports `--dry-run`, which is the default and prints counts only.
   - Is idempotent: it skips documents that already have ciphertext.
   - Processes in batches, and verifies a decrypt round-trip for each document before writing.
3. **Verify:** check that the encrypted count equals the plaintext count, decrypt a sample, and take a backup that has been restore-tested.
4. **Cut-over release:** existence checks (`partner.ts:598`, `admin.ts:2224`) switch to `accountNumberCiphertext`. Stop writing plaintext.
5. **Purge:** `$unset bankAccount.accountNumber`, only after the cut-over has run cleanly for an agreed period. This is the only irreversible step and needs explicit approval.
6. **Rollback:** before the purge, revert the cut-over release, because plaintext is still present. After the purge, use `decryptBankAccount()` to recover.

## Open decisions for the Product Owner
- **Key custody:** a deployment secret or a cloud KMS.
- **Retention:** is the full number kept at all once a payout provider holds a fund-account ID?
- **Admin access:** may any admin role ever view the full number, for example a FINANCE "reveal" with audit? The current recommendation is no.
