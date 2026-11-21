"""Persistent State Store for ZoAssist Autonomous Engineering Orchestration."""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

from .models import (
    ClaudeEscalationRecord,
    OrchestratorStateModel,
    OrchestratorStatus,
    ReviewVerdict,
    TaskRecord,
    TaskStatus,
)

logger = logging.getLogger("zoassist.state_store")

ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()
DEFAULT_STATE_DIR = ZOASSIST_ROOT / "tools" / "zoassist-orchestrator" / "state"


class StateStore:
    """Manages persistent orchestration state, checkpointing, and reconciliation."""

    def __init__(self, state_dir: Optional[Path] = None):
        self.state_dir = Path(state_dir) if state_dir else DEFAULT_STATE_DIR
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.checkpoints_dir = self.state_dir / "checkpoints"
        self.checkpoints_dir.mkdir(parents=True, exist_ok=True)
        self.state_file = self.state_dir / "orchestrator_state.json"
        self.tasks_file = self.state_dir / "tasks_ledger.json"
        self.lock_file = self.state_dir / "orchestrator.lock"

        self.state = self._load_or_init_state()
        self.tasks: Dict[str, TaskRecord] = self._load_tasks()

    def _load_or_init_state(self) -> OrchestratorStateModel:
        if self.state_file.exists():
            try:
                with open(self.state_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    return OrchestratorStateModel.model_validate(data)
            except Exception as e:
                logger.error(f"Error loading state from {self.state_file}: {e}")

        # Seed from existing .zoassist-orchestration/orchestrator-state.json if available
        existing_path = ZOASSIST_ROOT / ".zoassist-orchestration" / "orchestrator-state.json"
        cycle = 0
        completed = []
        if existing_path.exists():
            try:
                with open(existing_path, "r", encoding="utf-8") as f:
                    ex = json.load(f)
                    cycle = ex.get("cycleIndex", 32)
                    completed = ex.get("completedTaskIds", [])
            except Exception:
                pass

        return OrchestratorStateModel(
            system="ZoAssist CrewAI Autonomous Orchestrator",
            version="1.0.0",
            status=OrchestratorStatus.IDLE,
            cycle_index=cycle,
            completed_task_ids=completed,
        )

    def _load_tasks(self) -> Dict[str, TaskRecord]:
        if self.tasks_file.exists():
            try:
                with open(self.tasks_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    return {k: TaskRecord.model_validate(v) for k, v in data.items()}
            except Exception as e:
                logger.error(f"Error loading tasks from {self.tasks_file}: {e}")
        return {}

    def save(self) -> None:
        """Persist state and task ledger to disk."""
        self.state.last_checkpoint_at = datetime.utcnow().isoformat()
        with open(self.state_file, "w", encoding="utf-8") as f:
            f.write(self.state.model_dump_json(indent=2))

        with open(self.tasks_file, "w", encoding="utf-8") as f:
            dumped = {k: v.model_dump(mode="json") for k, v in self.tasks.items()}
            json.dump(dumped, f, indent=2, default=str)

    def checkpoint(self) -> str:
        """Creates an immutable checkpoint for the current cycle."""
        self.save()
        checkpoint_file = self.checkpoints_dir / f"checkpoint_cycle_{self.state.cycle_index:04d}.json"
        with open(checkpoint_file, "w", encoding="utf-8") as f:
            payload = {
                "state": self.state.model_dump(mode="json"),
                "tasks_count": len(self.tasks),
                "timestamp": datetime.utcnow().isoformat(),
            }
            json.dump(payload, f, indent=2, default=str)
        return str(checkpoint_file)

    def add_or_update_task(self, task: TaskRecord) -> None:
        task.updated_at = datetime.utcnow().isoformat()
        self.tasks[task.id] = task
        self.save()

    def get_task(self, task_id: str) -> Optional[TaskRecord]:
        return self.tasks.get(task_id)

    def select_next_eligible_task(self) -> Optional[TaskRecord]:
        """Selects the highest priority eligible task with all dependencies satisfied."""
        pending_tasks = [
            t for t in self.tasks.values()
            if t.status in (TaskStatus.PENDING, TaskStatus.FAILED)
            and t.attempts < t.max_retries
        ]

        if not pending_tasks:
            return None

        # Filter for satisfied dependencies
        eligible = []
        for t in pending_tasks:
            deps_met = all(dep in self.state.completed_task_ids for dep in t.dependencies)
            if deps_met:
                eligible.append(t)

        if not eligible:
            return None

        # Sort by priority (1 is highest), then by attempts ascending
        eligible.sort(key=lambda x: (x.priority, x.attempts, x.created_at))
        return eligible[0]

    def record_claude_escalation(self, record: ClaudeEscalationRecord) -> None:
        self.state.last_claude_escalation = record
        self.save()
