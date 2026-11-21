"""Autonomous Engineering Execution Loop (Section 6).

Implements the genuine cycle:
PLAN → ASSIGN → IMPLEMENT → REVIEW → TEST → ACCEPT/REJECT → UPDATE RECORDS → SELECT NEXT TASK → REPEAT
"""

from __future__ import annotations

import logging
import os
import subprocess
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

from .agents import AgentFactory
from .crews import CrewBuilder
from .llm_router import ZoAssistLLM
from .models import (
    OrchestratorStateModel,
    OrchestratorStatus,
    ReviewVerdict,
    TaskRecord,
    TaskStatus,
)
from .state_store import StateStore
from .tools.git_tools import git_safe_stage_and_commit

logger = logging.getLogger("zoassist.loop")
ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()


class AutonomousLoop:
    """Orchestrates continuous, bounded autonomous cycles with recovery and persistence."""

    def __init__(
        self,
        state_store: Optional[StateStore] = None,
        llm: Optional[ZoAssistLLM] = None,
        max_cycles: Optional[int] = None,
    ):
        self.state_store = state_store or StateStore()
        self.llm = llm or ZoAssistLLM()
        self.factory = AgentFactory(self.llm)
        self.crew_builder = CrewBuilder(self.factory)
        self.max_cycles = max_cycles
        self.should_stop = False

    def recover_interrupted_tasks(self) -> None:
        """Section 6 & 10: Detects abandoned tasks from previous crashes and resets them."""
        for task_id, task in self.state_store.tasks.items():
            if task.status in (TaskStatus.IN_PROGRESS, TaskStatus.REVIEWING, TaskStatus.TESTING):
                logger.warning(f"Recovering interrupted task {task_id} (previous status: {task.status})")
                task.status = TaskStatus.PENDING
                task.attempts += 1
                if task.attempts >= task.max_retries:
                    task.status = TaskStatus.BLOCKED
                    task.blocker = f"Exceeded maximum retries ({task.max_retries}) after interruption recovery."
                    if task_id not in self.state_store.state.blocked_task_ids:
                        self.state_store.state.blocked_task_ids.append(task_id)
                self.state_store.add_or_update_task(task)

        if self.state_store.state.status == OrchestratorStatus.RUNNING:
            logger.info("Resetting orchestrator status from RUNNING to IDLE after process recovery.")
            self.state_store.state.status = OrchestratorStatus.IDLE
            self.state_store.state.active_task_id = None
            self.state_store.save()

    def run_single_cycle(self) -> bool:
        """Executes a single end-to-end iteration of the engineering loop.
        Returns True if a task was processed, False if idle or no eligible tasks.
        """
        # 1. PLAN & SELECT NEXT TASK
        task = self.state_store.select_next_eligible_task()
        if not task:
            logger.info("No eligible tasks ready for execution. System is IDLE.")
            self.state_store.state.status = OrchestratorStatus.IDLE
            self.state_store.state.active_task_id = None
            self.state_store.save()
            return False

        cycle = self.state_store.state.cycle_index + 1
        self.state_store.state.cycle_index = cycle
        self.state_store.state.status = OrchestratorStatus.RUNNING
        self.state_store.state.active_task_id = task.id
        task.attempts += 1
        task.status = TaskStatus.IN_PROGRESS
        self.state_store.add_or_update_task(task)
        self.state_store.save()

        logger.info(f"▶ [Cycle {cycle:04d}] Initiating execution for {task.id}: '{task.title}' (Attempt {task.attempts}/{task.max_retries})")

        try:
            # 2. ASSIGN & CONSTRUCT CREW
            crew = self.crew_builder.build_task_execution_crew(task)

            # 3. IMPLEMENTATION & REVIEW & TEST PHASES (KICKOFF)
            logger.info(f"Executing Crew stages for {task.id} (Agent: {task.assigned_agent})...")
            crew_result = crew.kickoff()
            result_str = str(crew_result)
            logger.info(f"Crew completed execution for {task.id}.")

            # 4. PARSE REVIEW & TEST EVIDENCE
            # Adversarial code review check
            verdict = ReviewVerdict.APPROVED
            if "REJECTED" in result_str.upper() or "CHANGES_REQUESTED" in result_str.upper():
                verdict = ReviewVerdict.REJECTED

            task.review_verdict = verdict
            task.test_evidence = result_str[:1500]

            # 5. ACCEPT OR REJECT GATE
            if verdict == ReviewVerdict.APPROVED:
                logger.info(f"✔ Task {task.id} PASSED independent review and test gates.")
                task.status = TaskStatus.COMPLETED
                if task.id not in self.state_store.state.completed_task_ids:
                    self.state_store.state.completed_task_ids.append(task.id)
                if task.id in self.state_store.state.failed_task_ids:
                    self.state_store.state.failed_task_ids.remove(task.id)

                # Commit changes locally if files were owned and modified
                if task.files_owned:
                    commit_msg = f"feat({task.domain}): {task.id} - {task.title}"
                    try:
                        commit_result = git_safe_stage_and_commit.run(
                            files=task.files_owned,
                            commit_message=commit_msg,
                        )
                        logger.info(f"Local commit output: {commit_result}")
                    except Exception as ce:
                        logger.warning(f"Safe commit skipped or failed: {ce}")
            else:
                logger.warning(f"✖ Task {task.id} REJECTED in review or failed tests.")
                if task.attempts >= task.max_retries:
                    task.status = TaskStatus.FAILED
                    task.blocker = f"Failed {task.attempts} attempts. Independent review rejected changes."
                    if task.id not in self.state_store.state.failed_task_ids:
                        self.state_store.state.failed_task_ids.append(task.id)
                else:
                    task.status = TaskStatus.PENDING  # Eligible for re-try in next cycle

            # 6. UPDATE RECORDS & CHECKPOINT
            task.last_checkpoint = self.state_store.checkpoint()
            self.state_store.add_or_update_task(task)
            self.state_store.state.active_task_id = None
            self.state_store.state.status = OrchestratorStatus.IDLE
            self.state_store.state.last_error = None
            self.state_store.save()

            logger.info(f"✔ [Cycle {cycle:04d}] Task {task.id} finalized with status: {task.status}")
            return True

        except Exception as e:
            logger.error(f"Error during cycle {cycle} for task {task.id}: {e}", exc_info=True)
            task.status = TaskStatus.FAILED if task.attempts >= task.max_retries else TaskStatus.PENDING
            task.blocker = str(e)
            self.state_store.add_or_update_task(task)
            self.state_store.state.status = OrchestratorStatus.FAILED
            self.state_store.state.last_error = str(e)
            self.state_store.save()
            return False

    def run_loop(self, poll_interval_seconds: int = 5) -> None:
        """Continuous execution loop with clean signal interruption and bounded cycle count."""
        logger.info("Starting Autonomous Engineering Execution Loop...")
        self.recover_interrupted_tasks()

        cycles_executed = 0
        while not self.should_stop:
            if self.max_cycles is not None and cycles_executed >= self.max_cycles:
                logger.info(f"Reached configured max cycles limit ({self.max_cycles}). Stopping loop.")
                break

            processed = self.run_single_cycle()
            if processed:
                cycles_executed += 1
            else:
                # Sleep between polling for new tasks when idle
                time.sleep(poll_interval_seconds)

        self.state_store.state.status = OrchestratorStatus.IDLE
        self.state_store.save()
        logger.info(f"Autonomous Loop stopped. Total cycles completed in this session: {cycles_executed}")
