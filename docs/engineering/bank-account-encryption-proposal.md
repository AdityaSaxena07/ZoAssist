# Proposal: Encrypt partner bank account numbers at rest (v2, implementation-ready)

**Status:** Proposed. Not implemented. No migration has been run.
**Approval needed from:** the Product Owner and the owner of `routes/partner.ts`, `models/PartnerKyc.ts` and `routes/admin.ts`.
**Author:** Claude Code. v1 was written 19 Nov 2026; v2, also 19 Nov, adds the review below.
**Scope:** `PartnerKyc.bankAccount.accountNumber`.

## 1. Current state (verified 19 Nov 2026)

**Where the full account number is used:**

| Location | Use |
|---|---|
| `routes/partner.ts` `POST /kyc/bank-account` | Writes plaintext `accountNumber` and `maskedAccountNumber = maskAccountNumber(..)`. |
| `routes/partner.ts` `GET /profile` | Returns the masked value only. |
| `routes/partner.ts` go-online check | Checks only that a number exists. |
| `routes/admin.ts` `POST /partners/:uid/kyc/verify-bank` | Checks only that a number exists. |
| `routes/admin.ts` `GET /partners/:uid/kyc` | Redacted since `c30fd7f` (`redactKycForAdmin`). |
| Payouts | `PartnerPayout` stores only `bankAccountMasked` and `ifscCode`. Settlement is manual, by bank UTR. **No payout path reads the full number.** |

**Where it could leak:**
- **Logs:** `middleware/logging.ts` logs only method, URL, IP, status and request ID, never request bodies. The error handler logs `err` and the URL. No route logs KYC bodies. **No log exposure found.**
- **Validation errors:** zod failure responses (`fieldErrors`) echo messages, not values.
- **Admin console:** receives masked values only, and has a regression test (`admin-integration-hardening`, section 4).

**Records:**

| Database | KYC documents | Plaintext account numbers |
|---|---|---|
| `zoassist` (dev) | 0 | 0 |
| `zoassist_e2e` | 5 | 2 (test fixtures) |
| Production | unknown | unknown (not inspected: no access, and none requested) |

## 2. Review against the required checks

| Check | v1 gap | v2 resolution |
|---|---|---|
| Key management | Key source left open. | §3.1: versioned data keys, a separate HMAC key, fail-closed boot, rotation procedure. |
| Existing-record compatibility | "Dual-write" only. | §3.3: dual-read helpers, so every reader works with plaintext only, ciphertext only, or both. |
| Masking | Masked value stored separately and may drift. | `last4` is derived at write time from the plaintext. `maskedAccountNumber` is regenerated from `last4`. One helper. |
| Logs | Not analysed. | §1 verified no exposure. §3.5 adds a CI test that serialises every partner and admin response. |
| Migration verification | Counts only. | §4 step 3: counts, round-trip decryption of every document, fingerprint uniqueness, and a spot check against a backup. |
| Rollback | Revert the release. | §5: per-phase rollback. The purge is the single irreversible step, with explicit approval. |
| Payout continuity | Not analysed. | §6: payouts never read the full number. Eligibility checks use `hasBankAccount()`, which works in every phase. |

## 3. Design

### 3.1 Keys
- **Encryption:** AES-256-GCM with a random 12-byte IV per record, using `node:crypto`. No new dependency.
- **Data keys:**
  - `BANK_DATA_KEYS`: a JSON map `{ "<version>": "<base64 32-byte key>" }`.
  - `BANK_DATA_KEY_ACTIVE`: the version used for new writes. Old versions stay readable.
- **Fingerprint key:** `BANK_FINGERPRINT_KEY`, a separate 32-byte secret for HMAC-SHA256 fingerprints, used for duplicate-account detection without decrypting.
- **Boot rule:** production boot fails if either key is missing or not 32 bytes. This follows the existing `env-validator.ts` fail-closed pattern. Dev and test use generated keys.
- **Custody:** a deployment secret or a cloud KMS (decision D1). With KMS, `BANK_DATA_KEYS` hold KMS-wrapped keys that are unwrapped once at boot.
- **Rotation:** add a new version, set it active, then re-encrypt in the background with the same idempotent script as §4. Old versions are removed only after a count shows 0 records on them.

### 3.2 Stored fields (`bankAccount`)

| Field | Purpose |
|---|---|
| `accountNumberCiphertext`, `accountNumberIv`, `accountNumberTag` | Base64 ciphertext, IV and authentication tag. |
| `accountNumberKeyVersion` | Which data key encrypted it. |
| `accountNumberFingerprint` | HMAC-SHA256 of the normalised number. Indexed, not unique; duplicate policy is decision D3. |
| `last4` | Last four digits, for masking. |
| `maskedAccountNumber` | Unchanged, now produced from `last4`. |

Additional authenticated data is `partnerUid`, so a ciphertext copied to another partner fails to decrypt.

### 3.3 One module, dual-read (`lib/bank-crypto.ts`)
- `encryptBankAccount(partnerUid, plain)` returns the fields in §3.2.
- `decryptBankAccount(partnerUid, bank, { reason, actor })` writes an audit log entry. Only the future payout integration may call it.
- `hasBankAccount(bank)` is true when either ciphertext or the legacy plaintext is present. It replaces the two existence checks.
- `maskedOf(bank)` uses `last4` when present, otherwise the legacy `maskedAccountNumber`.

### 3.4 Write path
`POST /kyc/bank-account` normalises the number (digits only, length check), then calls `encryptBankAccount`. The plaintext is not stored once phase 3 below begins.

### 3.5 Guards
1. A CI test serialises the responses of every `/v1/partner/*` and `/v1/admin/*` endpoint for a fixture with a known account number, and fails if the digits appear.
2. Lint-level grep in CI: there is no `accountNumber` read outside `lib/bank-crypto.ts` and the backfill script.

## 4. Migration (dry-run first; each phase is a separate release)

| Phase | Change | Data effect |
|---|---|---|
| 1. Dual-write | New writes store ciphertext **and** plaintext. Readers use `hasBankAccount` and `maskedOf`. | None to existing records. |
| 2. Backfill | `scripts/encrypt-bank-accounts.ts` (see the notes below). | Adds ciphertext fields only. Plaintext untouched. |
| 3. Verify | Encrypted count = plaintext count. Every document round-trips. Fingerprints are recomputed and match. A restore-tested backup exists. A ten-record sample is checked against the backup by a second person. | Read-only. |
| 4. Cut-over | Stop writing plaintext. | New records are ciphertext only. |
| 5. Purge (**approval required, irreversible**) | `$unset bankAccount.accountNumber`, only after an agreed soak period with zero decrypt errors. | Removes plaintext. |

**Backfill script (phase 2):**
- `--dry-run` is the default.
- Idempotent: it skips documents that already have ciphertext.
- Batches of 100.
- Per document it encrypts, decrypts in memory, compares, and only then writes.
- It writes a JSON report with counts and the IDs that failed, never numbers.

## 5. Rollback
- **Phases 1–4:** revert the release. Plaintext is still present, and `hasBankAccount` and `maskedOf` keep working either way.
- **After phase 5:** restore from the phase-3 backup, or decrypt with the retained keys. **Losing the keys after phase 5 makes the numbers unrecoverable.** Key escrow is decision D2.

## 6. Payout continuity
- **Today:** no payout or settlement path reads the full number. Payout generation copies `maskedAccountNumber` and `ifscCode` only, so it continues unchanged in every phase.
- **Eligibility:** the go-online and bank-verification checks switch to `hasBankAccount()` in phase 1, so they behave the same before, during and after the migration.
- **Existing records:** no existing `PartnerPayout` record is modified by any phase.

## 7. Unresolved security decisions
- **D1. Key custody:** a deployment secret store or a cloud KMS. If KMS, which provider and which IAM principal.
- **D2. Escrow and recovery:** who holds a recovery copy of the data keys, and the rotation cadence.
- **D3. Duplicate accounts:** may two partners register the same account? This decides whether the fingerprint index is unique or only alerts.
- **D4. Purge:** whether to delete plaintext at all, and after how long.
- **D5. Admin reveal:** whether any role (for example FINANCE) may ever reveal a full number, with audit. Recommendation: no.
- **D6. Production inventory:** the production record count and backup and restore capability must be confirmed by someone with production access before phase 2.
