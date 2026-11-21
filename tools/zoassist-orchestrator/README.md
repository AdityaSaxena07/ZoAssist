# ZoAssist CrewAI Autonomous Engineering Orchestrator

## Overview

The **ZoAssist CrewAI Autonomous Engineering Orchestrator** is an enterprise-grade, autonomous, iterative, parallel engineering system integrated into the ZoAssist development environment.

It operates under a **hybrid architecture**:
- **Antigravity** remains the project control surface, system of record, and strategic governance authority.
- **CrewAI** (pinned at `v1.15.44`) provides local task execution, multi-agent crew pipelines (Specialist Implementation → Adversarial Code Review → Automated QA Verification), and workflow orchestration.
- **Dedicated Isolated Environment**: Hosted in `tools/zoassist-orchestrator/` with its own isolated Python virtual environment (`python3.13`), ensuring zero pollution of mobile (`apps/mobile`) or backend (`apps/backend`) production dependencies.

---

## Architecture & 13-Agent Specialized Roster

The orchestrator provisions 13 domain-specialized agents configured in `config/agents.yaml`:

| Role ID | Agent Name | Primary Mandate | Assigned Tooling |
|---|---|---|---|
| `chief_orchestrator` | Chief Orchestrator | Strategic architecture, requirements, task priority, and release gates | `read_zoassist_file`, `git_status_check`, `inspect_dispatch_rules` |
| `reference_analyst` | Reference Research Analyst | Benchmark decompiled Pronto/Snabbit APKs and codebase knowledge graph | `read_zoassist_file`, `search_reference_apks`, `query_code_graph` |
| `feature_gap_analyst` | Feature Gap Analyst | Identifies platform deficits against reference apps and specifications | `read_zoassist_file`, `search_reference_apks` |
| `backend_engineer` | Backend Engineer | Go/Node/TypeScript microservices, Express/MongoDB, API endpoints | `read_zoassist_file`, `write_zoassist_file`, `run_backend_tests`, `invoke_claude_specialist_fallback` |
| `mobile_engineer` | Mobile Engineer | React Native / Expo customer and partner mobile applications | `read_zoassist_file`, `write_zoassist_file`, `run_mobile_tests`, `invoke_claude_specialist_fallback` |
| `admin_web_engineer` | Admin/Web Engineer | React / Vite administrative portal, operational dashboards | `read_zoassist_file`, `write_zoassist_file`, `run_backend_tests`, `invoke_claude_specialist_fallback` |
| `database_architect` | Database & Architecture Engineer | MongoDB schemas, compound/2dsphere indexes, concurrency, transactions | `read_zoassist_file`, `write_zoassist_file`, `inspect_dispatch_rules` |
| `code_reviewer` | Code Reviewer | Adversarial static code review, security, and invariant enforcement | `read_zoassist_file`, `git_status_check` |
| `reference_qa` | Reference QA Engineer | Verifies UX parity against Pronto/Snabbit decompiled benchmarks | `read_zoassist_file`, `run_mobile_tests`, `search_reference_apks` |
| `application_qa` | Application QA Engineer | Vitest and Jest automated test suites, end-to-end regression validation | `read_zoassist_file`, `run_backend_tests`, `run_mobile_tests` |
| `integration_api_test_engineer` | Integration/API Test Engineer | HTTP contracts, idempotent payloads, error boundaries, CORS | `read_zoassist_file`, `run_backend_tests`, `run_mobile_tests` |
| `device_compatibility_qa` | Device Compatibility QA Engineer | Viewport scaling, Android back handler, offline degradation, haptics | `read_zoassist_file`, `run_mobile_tests`, `search_reference_apks` |
| `security_performance_engineer` | Security & Performance Engineer | OWASP Top 10, auth hardening, HMAC quote signatures, rate limits, PII | `read_zoassist_file`, `run_backend_tests`, `inspect_dispatch_rules` |

---

## Directory Structure

```
tools/zoassist-orchestrator/
├── .gitignore                      # Excludes .venv/, logs/, runtime state
├── pyproject.toml                  # Python package configuration
├── requirements.txt                # Pinned dependency manifest
├── README.md                       # Architecture, operations, and guidelines
├── config/
│   ├── agents.yaml                 # 13 agent definitions (roles, goals, backstories)
│   └── orchestrator.env.example    # Configuration template
├── scripts/
│   ├── install.sh                  # One-command installer and verifier
│   ├── launch_supervisor.sh        # Background supervisor execution wrapper
│   └── orchestrator.py             # CLI runner entrypoint
├── src/
│   ├── __init__.py
│   ├── agents.py                   # 13-agent factory binding tools & LLM router
│   ├── cli.py                      # Click & Rich CLI interface
│   ├── crews.py                    # Sequential crew builder (Implementation → Review → QA)
│   ├── llm_router.py               # Gemini default + Claude Code CLI fallback router
│   ├── loop.py                     # Autonomous engineering cycle engine
│   ├── models.py                   # Pydantic data models & status enums
│   ├── state_store.py              # Persistent state store, checkpoints, task selector
│   ├── supervisor.py               # Background daemon process supervisor & PID management
│   ├── test_suite.py               # 6-stage capability validation suite
│   └── tools/
│       ├── __init__.py
│       ├── claude_fallback_tool.py # 11-step Claude escalation protocol wrapper
│       ├── file_tools.py           # Safe file read/write with boundary defenses
│       ├── git_tools.py            # Section 12 Git hygiene (exact staging, push blocked)
│       ├── research_tools.py       # Graphify query, decompiled APK search, dispatch rules
│       └── test_tools.py           # Vitest and Jest automated test runners
├── state/                          # Runtime state, checkpoints, escalation audit logs
└── logs/                           # Daemon logs (orchestrator.log)
```

---

## Autonomous Engineering Loop

The autonomous loop enforces a genuine execution cycle across sessions and turns:

```
PLAN → ASSIGN → IMPLEMENT → REVIEW → TEST → ACCEPT/REJECT → UPDATE RECORDS → SELECT NEXT TASK → REPEAT
```

### Key Loop Properties:
1. **Deterministic Selection**: Selects highest-priority eligible task whose dependencies are satisfied.
2. **Single-Writer Safety**: Checks file ownership boundaries; prohibits concurrent modification of shared files.
3. **Adversarial Gate**: Code changes must pass independent review by `code_reviewer`.
4. **Automated Verification**: Vitest and Jest test suites must pass 100%.
5. **Section 12 Git Hygiene**: Only exact files are staged; wildcard staging (`git add .`) and remote push are strictly prohibited.
6. **Recovery & Bounded Retries**: Max 3 attempts per task; interrupted/crashed tasks are detected and recovered on startup.

---

## Model Routing & Claude Code Fallback Protocol

### Model Tiering:
- **Default**: `gemini/gemini-2.5-flash` for all routine planning, implementation, review, and test generation.
- **Specialist Fallback**: `Claude Code CLI` (`/Users/saxena/.local/bin/claude`) invoked **only** when Gemini encounters verified technical blockers or repeated failures.

### Mandatory 11-Step Claude Escalation Protocol:
1. Document exact task ID and technical blocker.
2. Record previous Gemini attempts and failure reason.
3. Define strict file scope.
4. Verify no file ownership conflicts.
5. Format prompt with protocol metadata.
6. Invoke headless Claude Code CLI (`claude -p "<prompt>"`).
7. Capture exit code and output.
8. Validate output independently using automated test suites.
9. Log escalation to `state/claude_escalations.jsonl`.
10. Update persistent task state and checkpoint.
11. Continue autonomous loop.

---

## Operational Commands

All commands are executed using `scripts/launch_supervisor.sh` (or `python scripts/orchestrator.py`):

```bash
# 1. Run full 6-stage capability validation suite
./tools/zoassist-orchestrator/scripts/launch_supervisor.sh validate

# 2. Inspect live orchestrator status table
./tools/zoassist-orchestrator/scripts/launch_supervisor.sh status

# 3. Execute a single bounded autonomous engineering cycle
./tools/zoassist-orchestrator/scripts/launch_supervisor.sh cycle

# 4. Start the background supervisor daemon
./tools/zoassist-orchestrator/scripts/launch_supervisor.sh start

# 5. Stop the background supervisor daemon
./tools/zoassist-orchestrator/scripts/launch_supervisor.sh stop
```

---

## Git Hygiene Rules (Section 12)

- **Local Commits**: Permitted using `git_safe_stage_and_commit` with descriptive conventional messages.
- **Remote Push**: **STRICTLY PROHIBITED** under all automated operations.
- **Exact File Staging**: Only explicit file paths may be passed. Any use of `git add .`, `-A`, or `*` is blocked with an immediate invariant error.
- **Diff Inspection**: `git diff --cached` is inspected prior to commit creation.
