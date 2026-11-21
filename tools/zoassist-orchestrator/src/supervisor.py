"""ZoAssist Process Supervisor.

Manages daemon lifecycle, PID files, log redirection, process monitoring,
and graceful shutdown.
"""

from __future__ import annotations

import logging
import os
import signal
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Dict, Optional

from .loop import AutonomousLoop
from .models import OrchestratorStatus
from .state_store import StateStore

logger = logging.getLogger("zoassist.supervisor")

ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()
ORCHESTRATOR_DIR = ZOASSIST_ROOT / "tools" / "zoassist-orchestrator"
PID_FILE = ORCHESTRATOR_DIR / "state" / "supervisor.pid"
LOG_FILE = ORCHESTRATOR_DIR / "logs" / "orchestrator.log"


class ProcessSupervisor:
    """Controls the background lifecycle of the ZoAssist CrewAI Orchestrator."""

    def __init__(self, state_store: Optional[StateStore] = None):
        self.state_store = state_store or StateStore()
        self.pid_file = PID_FILE
        self.log_file = LOG_FILE
        self.pid_file.parent.mkdir(parents=True, exist_ok=True)
        self.log_file.parent.mkdir(parents=True, exist_ok=True)

    def is_running(self) -> Optional[int]:
        """Returns PID if process is actively running, else None."""
        if not self.pid_file.exists():
            return None
        try:
            with open(self.pid_file, "r") as f:
                pid = int(f.read().strip())
            # Check if PID exists and is alive
            os.kill(pid, 0)
            return pid
        except (ProcessLookupError, ValueError):
            # Stale PID file
            if self.pid_file.exists():
                self.pid_file.unlink()
            return None
        except PermissionError:
            return pid

    def start_daemon(self, max_cycles: Optional[int] = None) -> int:
        """Starts the autonomous orchestrator loop in background mode."""
        pid = self.is_running()
        if pid:
            raise RuntimeError(f"Orchestrator supervisor is already running with PID {pid}")

        python_bin = str(ORCHESTRATOR_DIR / ".venv" / "bin" / "python")
        cli_script = str(ORCHESTRATOR_DIR / "scripts" / "orchestrator.py")

        cmd = [python_bin, cli_script, "run-internal"]
        if max_cycles:
            cmd.extend(["--max-cycles", str(max_cycles)])

        env = os.environ.copy()
        env["PYTHONPATH"] = str(ORCHESTRATOR_DIR)
        env["CREWAI_TRACING_ENABLED"] = "false"
        env["CREWAI_TELEMETRY_OPT_OUT"] = "true"
        env["OTEL_SDK_DISABLED"] = "true"

        with open(self.log_file, "a", encoding="utf-8") as out:
            out.write(f"\n--- Orchestrator Daemon Launched at {datetime.utcnow().isoformat()} ---\n")
            out.flush()
            proc = subprocess.Popen(
                cmd,
                cwd=str(ZOASSIST_ROOT),
                env=env,
                stdout=out,
                stderr=subprocess.STDOUT,
                start_new_session=True,  # Detach from controlling tty
            )

        with open(self.pid_file, "w", encoding="utf-8") as f:
            f.write(str(proc.pid))

        self.state_store.state.pid = proc.pid
        self.state_store.state.status = OrchestratorStatus.RUNNING
        self.state_store.save()

        return proc.pid

    def stop_daemon(self, timeout_sec: int = 15) -> bool:
        """Gracefully stops the background supervisor using SIGTERM, falling back to SIGKILL."""
        pid = self.is_running()
        if not pid:
            if self.pid_file.exists():
                self.pid_file.unlink()
            self.state_store.state.status = OrchestratorStatus.IDLE
            self.state_store.state.pid = None
            self.state_store.save()
            return True

        try:
            os.kill(pid, signal.SIGTERM)
            start = time.time()
            while time.time() - start < timeout_sec:
                try:
                    os.kill(pid, 0)
                    time.sleep(0.5)
                except ProcessLookupError:
                    break
            else:
                # Force kill if still running
                os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

        if self.pid_file.exists():
            self.pid_file.unlink()

        self.state_store.state.pid = None
        self.state_store.state.status = OrchestratorStatus.IDLE
        self.state_store.save()
        return True

    def get_status_summary(self) -> Dict[str, any]:
        """Collects live status information for telemetry and reporting."""
        pid = self.is_running()
        state = self.state_store.state
        status_name = "RUNNING" if pid else "STOPPED"
        if not pid and state.status == OrchestratorStatus.RUNNING:
            status_name = "CRASHED/INTERRUPTED"

        return {
            "system": state.system,
            "version": state.version,
            "supervisor_status": status_name,
            "state_status": state.status.value,
            "pid": pid,
            "cycle_index": state.cycle_index,
            "active_task_id": state.active_task_id,
            "completed_tasks_count": len(state.completed_task_ids),
            "blocked_tasks_count": len(state.blocked_task_ids),
            "failed_tasks_count": len(state.failed_task_ids),
            "active_model": state.active_model,
            "last_checkpoint": state.last_checkpoint_at,
            "log_file": str(self.log_file),
            "last_error": state.last_error,
        }
