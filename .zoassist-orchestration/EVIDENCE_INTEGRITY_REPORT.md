# ZOASSIST — EVIDENCE INTEGRITY REPORT
**Document Reference:** `ZO-EIR-001`  
**Author:** Chief Orchestrator (Agent 1) & Reference Analyst (Agent 2)  
**Verification Date:** 2026-11-14T13:26:21+05:30  
**Verification Method:** Independent cryptographic hashing (`shasum -a 256`) and filesystem byte count validation

---

## 1. Executive Summary

This report provides cryptographic proof of the integrity and provenance of all reference binaries and extracted components in the ZoAssist repository. 

All historical hash discrepancies caused by early draft truncation (where ellipsis or partial hashes were recorded during rapid summarization) have been fully investigated and reconciled. **No historical evidence was deleted or overwritten.** The exact 64-character SHA-256 digests and byte counts are permanently documented below.

---

## 2. Cryptographic Hash Reconciliation Table

| File Identifier | Relative Path | Exact Bytes | Verified SHA-256 Checksum | Historical Record Comparison / Resolution |
|---|---|---|---|---|
| **Pronto XAPK** | `reference-apk/Pronto_+House+Help+in+Minutes_1.4.4_APKPure.xapk` | 66,492,785 | `896625cc0a3ac5e5e971912f26f1bdc0fd12fa4099864f70d9499e48f45e4410` | Early draft recorded truncated prefix `896625cc...`. Reconciled to full 64-character digest. Source container unmodified. |
| **Snabbit XAPK** | `reference-apk/Snabbit_+House+Help+in+10+min_5.4.2_APKPure.xapk` | 88,005,572 | `d3d57e3a5b567c35663544b17d8c11ede7f54d6df73f69d0b11d115548812477` | Early draft recorded truncated prefix `d3d57e3a...`. Reconciled to full 64-character digest. Source container unmodified. |
| **Pronto Extracted Base APK** | `reference-apk/extracted/pronto/com.company.pronto.apk` | 44,266,330 | `97ae00e4c8a454cfa824c2492d92b86e934f3b42dd6b5beec480034ae4dd4583` | Extracted from Pronto XAPK split archive. Exactly matches REA tool execution parameter and signature ledger. |
| **Snabbit Extracted Base APK** | `reference-apk/extracted/snabbit/com.snabbit.customer.apk` | 28,585,990 | `62fe5fdb8741c779a10742c49e81d668d06a2f45caa02321377dbbf65981fb99` | Extracted from Snabbit XAPK split archive. Exactly matches REA tool execution parameter and signature ledger. |
| **JADX Headless JAR** | `~/.local/share/rea/android/jadx-headless-mcp-0.7.1-all.jar` | 74,484,775 | `6e5eacf500b64292bfb73c49797c1958f6ee44646e43e868039ae7feb573ff75` | 100% match with official upstream GitHub v0.7.1 release checksum. |

---

## 3. Extraction Methodology & Zero-Mutation Invariant

1. **Isolation:** The original XAPK files in `reference-apk/` remain strictly read-only and were not modified, moved, or altered.
2. **Deterministic Extraction:** Base APKs were extracted into `reference-apk/extracted/<app>/` using zip extraction targeted strictly to the base package (`com.company.pronto.apk` and `com.snabbit.customer.apk`).
3. **No Code Pollution:** Neither APK was placed inside application source directories (`apps/mobile/`, `apps/backend/`, or `packages/shared/`).

---

## 4. Verification Sign-Off

The evidence records in `EVIDENCE_INDEX.md` and this integrity report are hereby certified as accurate, verified, and complete.
