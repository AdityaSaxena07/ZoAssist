"""Automated test execution tools for ZoAssist agents."""

import os
import subprocess
from pathlib import Path
from typing import Optional
from crewai.tools import tool

ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()


@tool("run_backend_tests")
def run_backend_tests(test_file: Optional[str] = None) -> str:
    """Run backend Vitest test suites.

    Args:
        test_file: Optional path or name of specific test file (e.g. 'worker-app-download.test.ts')
    """
    cmd = ["npm", "run", "test", "--workspace=apps/backend"]
    if test_file:
        cmd = ["npx", "vitest", "run", f"src/tests/{test_file}"]
        cwd = ZOASSIST_ROOT / "apps" / "backend"
    else:
        cwd = ZOASSIST_ROOT

    try:
        res = subprocess.run(
            cmd,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=120,
        )
        output = res.stdout if res.stdout.strip() else res.stderr
        # Return summary lines
        lines = [line for line in output.split("\n") if "PASS" in line or "FAIL" in line or "Tests" in line or "passed" in line or "failed" in line or "Duration" in line]
        summary = "\n".join(lines[-15:]) if lines else output[-800:]
        status = "PASS" if res.returncode == 0 else "FAIL"
        return f"[{status}] Backend Vitest Result (Exit code {res.returncode}):\n{summary}"
    except subprocess.TimeoutExpired:
        return "Error: Backend test run timed out after 120 seconds."
    except Exception as e:
        return f"Error executing backend tests: {e}"


@tool("run_mobile_tests")
def run_mobile_tests(test_file: Optional[str] = None) -> str:
    """Run mobile Jest test suites.

    Args:
        test_file: Optional path or name of specific test file
    """
    cmd = ["npm", "run", "test", "--workspace=apps/mobile"]
    if test_file:
        cmd = ["npx", "jest", test_file]
        cwd = ZOASSIST_ROOT / "apps" / "mobile"
    else:
        cwd = ZOASSIST_ROOT

    try:
        res = subprocess.run(
            cmd,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=120,
        )
        output = res.stdout if res.stdout.strip() else res.stderr
        lines = [line for line in output.split("\n") if "PASS" in line or "FAIL" in line or "Test Suites" in line or "Tests" in line or "Time" in line]
        summary = "\n".join(lines[-15:]) if lines else output[-800:]
        status = "PASS" if res.returncode == 0 else "FAIL"
        return f"[{status}] Mobile Jest Result (Exit code {res.returncode}):\n{summary}"
    except subprocess.TimeoutExpired:
        return "Error: Mobile test run timed out after 120 seconds."
    except Exception as e:
        return f"Error executing mobile tests: {e}"
