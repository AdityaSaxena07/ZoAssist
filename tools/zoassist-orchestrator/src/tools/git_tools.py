"""Git hygiene tools enforcing Section 12 rules:
- Local commits allowed
- Remote push strictly FORBIDDEN
- Exact file staging ONLY (no `git add .`)
- Diff inspection before commit
- No destructive git operations (no reset --hard, no rebase, no amend)
"""

import os
import subprocess
from pathlib import Path
from typing import List
from crewai.tools import tool

ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()


@tool("git_status_check")
def git_status_check() -> str:
    """Check working tree status in the ZoAssist repository."""
    try:
        res = subprocess.run(
            ["git", "status", "--short"],
            cwd=ZOASSIST_ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        return res.stdout or "Working tree clean."
    except Exception as e:
        return f"Error executing git status: {e}"


@tool("git_safe_stage_and_commit")
def git_safe_stage_and_commit(files: List[str], commit_message: str) -> str:
    """Safely stages ONLY the explicitly specified files and commits them locally.
    Enforces that remote push is forbidden and no wildcard staging is used.

    Args:
        files: List of exact file paths to stage (e.g. ['apps/backend/src/app.ts'])
        commit_message: Descriptive conventional commit message
    """
    if not files or not isinstance(files, list):
        return "Error: You must provide an explicit list of exact files to stage. Wildcard staging is forbidden."

    # Validate each file
    for f in files:
        if f in [".", "*", "-A", "--all"]:
            return "VIOLATION: Wildcard staging (`git add .` or `-A`) is strictly forbidden by Section 12 Git Hygiene."
        target = (ZOASSIST_ROOT / f).resolve()
        if not target.exists():
            return f"Error: Target file {f} does not exist."

    try:
        # Stage only explicit files
        stage_cmd = ["git", "add"] + files
        subprocess.run(stage_cmd, cwd=ZOASSIST_ROOT, check=True, capture_output=True)

        # Inspect diff --cached
        diff_res = subprocess.run(
            ["git", "diff", "--cached", "--stat"],
            cwd=ZOASSIST_ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        staged_stat = diff_res.stdout.strip()

        # Execute commit
        commit_res = subprocess.run(
            ["git", "commit", "-m", commit_message],
            cwd=ZOASSIST_ROOT,
            capture_output=True,
            text=True,
            check=True,
        )

        # Get commit SHA
        sha_res = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=ZOASSIST_ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        commit_sha = sha_res.stdout.strip()[:8]

        return (
            f"✔ Successfully created local commit [{commit_sha}]: {commit_message}\n"
            f"Staged files:\n{staged_stat}\n"
            "Remote push was NOT executed (governance policy strictly forbids automated remote push)."
        )
    except subprocess.CalledProcessError as e:
        return f"Git commit failed: {e.stderr or e.stdout}"
    except Exception as e:
        return f"Unexpected error during safe commit: {e}"
