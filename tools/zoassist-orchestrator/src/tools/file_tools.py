"""File manipulation and safety tools for ZoAssist CrewAI agents."""

import os
from pathlib import Path
from typing import List, Optional
from crewai.tools import tool

ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()


@tool("read_zoassist_file")
def read_zoassist_file(relative_path: str) -> str:
    """Read contents of a file within the ZoAssist repository safely.

    Args:
        relative_path: Path relative to repository root (e.g. 'apps/backend/src/app.ts')
    """
    target = (ZOASSIST_ROOT / relative_path).resolve()
    if not str(target).startswith(str(ZOASSIST_ROOT)):
        return f"Error: Access denied. Path {relative_path} is outside repository root."
    if not target.exists():
        return f"Error: File {relative_path} does not exist."
    try:
        with open(target, "r", encoding="utf-8") as f:
            return f.read()
    except Exception as e:
        return f"Error reading {relative_path}: {e}"


@tool("write_zoassist_file")
def write_zoassist_file(relative_path: str, content: str) -> str:
    """Write or update a file within the ZoAssist repository.
    Verifies the file does not violate active ownership boundaries.

    Args:
        relative_path: Path relative to repository root
        content: Complete content to write
    """
    target = (ZOASSIST_ROOT / relative_path).resolve()
    if not str(target).startswith(str(ZOASSIST_ROOT)):
        return f"Error: Access denied. Path {relative_path} is outside repository root."

    # Invariant: Never overwrite package-lock.json or node_modules directly
    if "node_modules" in relative_path or "package-lock.json" in relative_path:
        return f"Error: Modification of {relative_path} is prohibited by governance policy."

    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with open(target, "w", encoding="utf-8") as f:
            f.write(content)
        return f"Successfully wrote {len(content)} characters to {relative_path}"
    except Exception as e:
        return f"Error writing {relative_path}: {e}"
