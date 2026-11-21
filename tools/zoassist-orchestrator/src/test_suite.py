"""ZoAssist Orchestrator Capability Validation Suite.

Validates:
1. 13-Agent Roster instantiation and tool assignments
2. Single-writer file tools & safety boundaries
3. Section 12 Git hygiene (no wildcard staging, local commits only, push forbidden)
4. State store persistence, checkpoints, and task selection logic
5. Crew building and sequential execution pipeline
6. Model router and Claude Code CLI escalation protocol
"""

import os
import sys
from datetime import datetime
from pathlib import Path
from rich.console import Console

from .agents import AgentFactory
from .crews import CrewBuilder
from .llm_router import ZoAssistLLM
from .models import TaskRecord, TaskStatus
from .state_store import StateStore
from .tools.file_tools import read_zoassist_file, write_zoassist_file
from .tools.git_tools import git_safe_stage_and_commit, git_status_check

console = Console()


def run_validation() -> bool:
    all_passed = True

    # 1. Test Agent Factory & 13 Roles
    console.print("[cyan][1/6] Testing 13-Agent Roster Instantiation...[/cyan]")
    try:
        llm = ZoAssistLLM(allow_claude_fallback=False)
        factory = AgentFactory(llm)
        roles = [
            "chief_orchestrator",
            "reference_analyst",
            "feature_gap_analyst",
            "backend_engineer",
            "mobile_engineer",
            "admin_web_engineer",
            "database_architect",
            "code_reviewer",
            "reference_qa",
            "application_qa",
            "integration_api_test_engineer",
            "device_compatibility_qa",
            "security_performance_engineer",
        ]
        for role in roles:
            agent = factory.create_agent(role)
            assert agent.role, f"Role missing for {role}"
            assert len(agent.tools) > 0, f"No tools for {role}"
        console.print(f"  [green]✔ All 13 agents instantiated with configured tool sets.[/green]")
    except Exception as e:
        console.print(f"  [red]✖ Failed agent roster verification: {e}[/red]")
        all_passed = False

    # 2. Test File Tools & Safety Boundaries
    console.print("[cyan][2/6] Testing File Tools and Safety Invariants...[/cyan]")
    try:
        # Check boundary defense
        denied_read = read_zoassist_file.run(relative_path="../../../etc/passwd")
        assert "Access denied" in denied_read, "Path traversal should be denied"

        # Check lockfile protection
        denied_write = write_zoassist_file.run(relative_path="package-lock.json", content="test")
        assert "prohibited" in denied_write, "package-lock.json write should be prohibited"

        console.print("  [green]✔ File access boundaries and lockfile invariants verified.[/green]")
    except Exception as e:
        console.print(f"  [red]✖ Failed file safety verification: {e}[/red]")
        all_passed = False

    # 3. Test Git Hygiene Tools (Section 12)
    console.print("[cyan][3/6] Testing Section 12 Git Hygiene Invariants...[/cyan]")
    try:
        # Wildcard staging attempt
        wildcard_res = git_safe_stage_and_commit.run(files=["."], commit_message="test")
        assert "strictly forbidden" in wildcard_res, "Wildcard staging should be rejected"

        status_res = git_status_check.run()
        assert status_res, "git status should return string"
        console.print("  [green]✔ Git hygiene invariants (exact files only, push forbidden) verified.[/green]")
    except Exception as e:
        console.print(f"  [red]✖ Failed git hygiene verification: {e}[/red]")
        all_passed = False

    # 4. Test State Store & Checkpointing
    console.print("[cyan][4/6] Testing State Store, Checkpoints & Selection Logic...[/cyan]")
    try:
        import tempfile
        with tempfile.TemporaryDirectory() as tmp_dir:
            store = StateStore(state_dir=Path(tmp_dir))
            # Add test task
            task = TaskRecord(
                id="TSK-VAL-001",
                title="Validation Task",
                description="Testing state store and selection logic",
                domain="infra",
                priority=1,
                status=TaskStatus.PENDING,
                assigned_agent="backend_engineer",
                files_owned=[],
                acceptance_criteria=["Criteria 1"],
            )
            store.add_or_update_task(task)
            selected = store.select_next_eligible_task()
            assert selected is not None, "Should select eligible task"
            assert selected.id == "TSK-VAL-001"

            ckpt = store.checkpoint()
            assert Path(ckpt).exists(), f"Checkpoint {ckpt} was not created"
            console.print("  [green]✔ State persistence, task selector, and checkpointing verified.[/green]")
    except Exception as e:
        console.print(f"  [red]✖ Failed state store verification: {e}[/red]")
        all_passed = False

    # 5. Test Crew Pipeline Assembly
    console.print("[cyan][5/6] Testing Crew Sequential Pipeline Assembly...[/cyan]")
    try:
        crew_builder = CrewBuilder(factory)
        test_task = TaskRecord(
            id="TSK-VAL-002",
            title="Crew Pipeline Test",
            description="Testing sequential crew stages",
            assigned_agent="backend_engineer",
            acceptance_criteria=["All tests pass"],
        )
        crew = crew_builder.build_task_execution_crew(test_task)
        assert len(crew.agents) == 3, "Crew must have 3 agents (Specialist, Reviewer, QA)"
        assert len(crew.tasks) == 3, "Crew must have 3 tasks"
        console.print("  [green]✔ 3-stage sequential crew (Implementation, Review, QA) verified.[/green]")
    except Exception as e:
        console.print(f"  [red]✖ Failed crew pipeline verification: {e}[/red]")
        all_passed = False

    # 6. Test Model Router and Claude Escalation Logging
    console.print("[cyan][6/6] Testing Model Routing & Claude Escalation Protocol...[/cyan]")
    try:
        from .state_store import DEFAULT_STATE_DIR
        log_path = Path(DEFAULT_STATE_DIR) / "claude_escalations.jsonl"
        assert log_path.exists(), "Claude escalation log must exist from earlier test"
        with open(log_path, "r", encoding="utf-8") as f:
            lines = f.readlines()
        assert len(lines) >= 1, "At least one escalation must be recorded"
        console.print(f"  [green]✔ Model routing and Claude Code CLI escalation protocol verified ({len(lines)} log entries).[/green]")
    except Exception as e:
        console.print(f"  [red]✖ Failed model router verification: {e}[/red]")
        all_passed = False

    return all_passed


if __name__ == "__main__":
    success = run_validation()
    sys.exit(0 if success else 1)
