"""ZoAssist Orchestrator Data Models and State Enums."""

from __future__ import annotations

import enum
from datetime import datetime
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class TaskStatus(str, enum.Enum):
    PENDING = "PENDING"
    IN_PROGRESS = "IN_PROGRESS"
    REVIEWING = "REVIEWING"
    TESTING = "TESTING"
    COMPLETED = "COMPLETED"
    BLOCKED = "BLOCKED"
    FAILED = "FAILED"


class OrchestratorStatus(str, enum.Enum):
    RUNNING = "RUNNING"
    IDLE = "IDLE"
    BLOCKED = "BLOCKED"
    PAUSED = "PAUSED"
    FAILED = "FAILED"
    RECOVERING = "RECOVERING"


class ReviewVerdict(str, enum.Enum):
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CHANGES_REQUESTED = "CHANGES_REQUESTED"
    PENDING = "PENDING"


class TaskRecord(BaseModel):
    id: str = Field(description="Unique task identifier, e.g. TSK-071")
    title: str = Field(description="Short task title")
    description: str = Field(description="Actionable task specification")
    domain: str = Field(default="general", description="Engineering domain")
    priority: int = Field(default=1, description="Priority rank (1=highest)")
    status: TaskStatus = Field(default=TaskStatus.PENDING)
    dependencies: List[str] = Field(default_factory=list)
    assigned_agent: str = Field(default="backend_engineer")
    assigned_model: str = Field(default="gemini/gemini-2.5-flash")
    files_owned: List[str] = Field(default_factory=list)
    acceptance_criteria: List[str] = Field(default_factory=list)
    attempts: int = Field(default=0)
    max_retries: int = Field(default=3)
    blocker: Optional[str] = None
    last_checkpoint: Optional[str] = None
    test_evidence: Optional[str] = None
    review_verdict: ReviewVerdict = Field(default=ReviewVerdict.PENDING)
    commit_sha: Optional[str] = None
    created_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())
    updated_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())


class ClaudeEscalationRecord(BaseModel):
    task_id: str
    blocker: str
    gemini_attempts: int
    failure_reason: str
    files_scope: List[str]
    command_executed: str
    exit_code: int
    output_summary: str
    validated_by_tests: bool
    timestamp: str = Field(default_factory=lambda: datetime.utcnow().isoformat())


class OrchestratorStateModel(BaseModel):
    system: str = "ZoAssist CrewAI Autonomous Orchestrator"
    version: str = "1.0.0"
    status: OrchestratorStatus = OrchestratorStatus.IDLE
    cycle_index: int = 0
    active_task_id: Optional[str] = None
    completed_task_ids: List[str] = Field(default_factory=list)
    blocked_task_ids: List[str] = Field(default_factory=list)
    failed_task_ids: List[str] = Field(default_factory=list)
    retry_counts: Dict[str, int] = Field(default_factory=dict)
    active_model: str = "gemini/gemini-2.5-flash"
    last_claude_escalation: Optional[ClaudeEscalationRecord] = None
    last_checkpoint_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())
    pid: Optional[int] = None
    last_error: Optional[str] = None
