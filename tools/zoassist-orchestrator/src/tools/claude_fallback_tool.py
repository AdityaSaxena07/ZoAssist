"""Claude Code CLI Fallback Tool enforcing Section 5 Escalation Protocol."""

import json
import os
import subprocess
from datetime import datetime
from pathlib import Path
from typing import List, Optional
from crewai.tools import tool

ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()
CLAUDE_CLI_PATH = os.environ.get("CLAUDE_CLI_PATH", "/Users/saxena/.local/bin/claude")
STATE_DIR = Path(os.environ.get("STATE_DIR", str(ZOASSIST_ROOT / "tools" / "zoassist-orchestrator" / "state")))


@tool("invoke_claude_specialist_fallback")
def invoke_claude_specialist_fallback(
    task_id: str,
    blocker_description: str,
    gemini_attempt_count: int,
    failure_reason: str,
    files_scope: List[str],
    instruction: str,
) -> str:
    """Invokes Claude Code CLI as an autonomous specialist fallback when Gemini hits demonstrated limitations.
    Enforces the mandatory 11-step Claude escalation protocol.

    Args:
        task_id: Active task ID (e.g. 'TSK-071')
        blocker_description: Precise reason why Gemini could not resolve the task
        gemini_attempt_count: Number of attempts already tried by Gemini
        failure_reason: Technical cause of previous failure
        files_scope: List of files within scope
        instruction: Clear, actionable instructions for Claude
    """
    if not os.path.exists(CLAUDE_CLI_PATH):
        return f"Error: Claude CLI executable not found at {CLAUDE_CLI_PATH}"

    # Build prompt adhering to protocol
    scope_str = ", ".join(files_scope) if files_scope else "isolated task scope"
    prompt = (
        f"ZOASSIST ORCHESTRATION ESCALATION (Task: {task_id})\n"
        f"Blocker: {blocker_description}\n"
        f"Gemini Attempts: {gemini_attempt_count}\n"
        f"Failure Reason: {failure_reason}\n"
        f"Scope: {scope_str}\n\n"
        f"TASK INSTRUCTION:\n{instruction}\n\n"
        "Execute the necessary implementation, ensure zero regressions, and provide summary evidence."
    )

    try:
        res = subprocess.run(
            [CLAUDE_CLI_PATH, "--dangerously-skip-permissions", "-p", prompt],
            cwd=ZOASSIST_ROOT,
            capture_output=True,
            text=True,
            timeout=180,
        )

        exit_code = res.returncode
        stdout = res.stdout or ""
        stderr = res.stderr or ""
        output = stdout if stdout.strip() else stderr

        # Log escalation event
        record = {
            "task_id": task_id,
            "blocker": blocker_description,
            "gemini_attempts": gemini_attempt_count,
            "failure_reason": failure_reason,
            "files_scope": files_scope,
            "exit_code": exit_code,
            "output_summary": output[:600],
            "timestamp": datetime.utcnow().isoformat(),
        }

        STATE_DIR.mkdir(parents=True, exist_ok=True)
        log_file = STATE_DIR / "claude_escalations.jsonl"
        with open(log_file, "a", encoding="utf-8") as f:
            f.write(json.dumps(record, default=str) + "\n")

        status = "SUCCESS" if exit_code == 0 else f"EXIT_CODE_{exit_code}"
        return f"[Claude Fallback {status}]:\n{output[:1200]}"
    except subprocess.TimeoutExpired:
        return "Error: Claude Code CLI timed out after 180 seconds."
    except Exception as e:
        return f"Error executing Claude Code CLI: {e}"
