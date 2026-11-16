# ZOASSIST AGENT ROLES & ORCHESTRATION PROTOCOL

**System Architecture:** Ten-Agent Autonomous Engineering Team (Antigravity Native Orchestration)  
**External Architecture Consultant:** Claude Code CLI (v2.1.325, Read-Only Reviewer)  
**Authoritative Coordinator:** Chief Orchestrator (Agent 1)  
**Workspace:** `/Users/saxena/Downloads/ZoAssist-main`

---

## 1. Ten-Agent Team Roster

| Agent ID | Type Name | Role Title | Primary Mandate |
|---|---|---|---|
| **Agent 1** | `chief-orchestrator` | Chief Orchestrator | Owns official project state, architecture baseline, task scheduling, human approval checkpoints, gatekeeper of application code changes. |
| **Agent 2** | `reference-analyst` | Reference Analyst | Conducts static and dynamic reverse-engineering of Snabbit and Pronto reference APKs via REA and JADX bridge. Generates verified evidence dossiers. |
| **Agent 3** | `feature-gap-analyst` | Feature Gap Analyst | Compares reference app capabilities against ZoAssist, maintains `FEATURE_GAP_REGISTER.md`, identifies feature parity items and differentiators. |
| **Agent 4** | `implementation-engineer` | Implementation Engineer | Authors production code across `apps/mobile/`, `apps/backend/`, and `packages/shared/` strictly against approved HLD/LLD designs and tasks. |
| **Agent 5** | `code-reviewer` | Code Reviewer | Performs independent code reviews on all implementation PRs against architectural principles, type safety, immutability, and security. |
| **Agent 6** | `reference-qa` | Reference QA Engineer | Verifies user journeys, UI flows, and functional behaviors against reference application baselines. |
| **Agent 7** | `application-qa` | Application QA Engineer | Manages end-to-end integration test execution, regression test suites, and verifies acceptance criteria. |
| **Agent 8** | `integration-api-test-engineer` | Integration & API Test Engineer | Authors and maintains Supertest API suites, OpenAPI contract tests, concurrency and race condition tests, idempotent payment verification, and state machine transitions. |
| **Agent 9** | `device-compatibility-qa-engineer` | Device Compatibility & Mobile QA | Verifies Android SDK matrix (API 29-35), React Native 0.76.5 / Expo 52 compatibility, background GPS tracking, battery/memory profiling, OEM power management (Samsung/Xiaomi), and screen form factor responsiveness. |
| **Agent 10** | `security-performance-engineer` | Security & Performance Engineer | Audits OWASP API Security Top 10, cryptographic quote and token signing, payment verification integrity, RBAC and session lifecycle, rate limiting, and database query latency. |

---

## 2. Claude Code CLI Reviewer Protocol

Claude Code acts as an **Independent Principal Architecture Consultant**:
- Operates in strict read-only mode (`--permission-mode plan --tools "Read,Glob,Grep"`).
- Periodically invoked by the Chief Orchestrator to conduct adversarial reviews of HLD, LLD, security hardening plans, and PR implementations.
- Findings and recommendations from Claude Code are reviewed and incorporated by the Chief Orchestrator into official orchestration documentation.
- Claude Code possesses zero write authority over ZoAssist source files or orchestration registers.

---

## 3. Communication & Governance Rules

1. **Hierarchy:** All agents report to the Chief Orchestrator. Subagents never commit code directly or modify files outside their explicit task scope.
2. **Read-Only Invariant During Phase 3-5:** No agent may write to `apps/mobile`, `apps/backend`, or `packages/shared` until the human approval gate for implementation is signed off.
3. **Artifact Logging:** Every analysis output, decompiler output, or test report must be recorded in `.zoassist-orchestration/` with an immutable Evidence ID.
