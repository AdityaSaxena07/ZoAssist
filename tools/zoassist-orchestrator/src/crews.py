"""ZoAssist Crew Assembly Module."""

import os
from crewai import Crew, Process, Task

from .agents import AgentFactory
from .models import TaskRecord

# Suppress telemetry prompt in background
os.environ["CREWAI_TRACING_ENABLED"] = "false"
os.environ["CREWAI_TELEMETRY_OPT_OUT"] = "true"
os.environ["OTEL_SDK_DISABLED"] = "true"


class CrewBuilder:
    def __init__(self, agent_factory: AgentFactory):
        self.factory = agent_factory

    def build_task_execution_crew(self, task_record: TaskRecord) -> Crew:
        """Constructs an isolated, multi-stage Crew for an assigned task:
        1. Implementation Stage (by assigned specialist)
        2. Independent Code Review Stage (by Code Reviewer)
        3. QA Verification Stage (by QA Engineer)
        """
        # 1. Specialist Agent
        specialist = self.factory.create_agent(task_record.assigned_agent)

        # 2. Reviewer Agent
        reviewer = self.factory.create_agent("code_reviewer")

        # 3. QA Agent
        qa = self.factory.create_agent("application_qa")

        # Define sequential tasks
        impl_task = Task(
            description=(
                f"Task: {task_record.id} — {task_record.title}\n"
                f"Specification:\n{task_record.description}\n"
                f"Target Files Owned: {task_record.files_owned}\n"
                f"Acceptance Criteria:\n" + "\n".join(f"- {c}" for c in task_record.acceptance_criteria)
            ),
            expected_output="Detailed implementation record detailing changes made and verification performed.",
            agent=specialist,
        )

        review_task = Task(
            description=(
                f"Conduct independent adversarial code review of the changes for {task_record.id}.\n"
                "Verify: Type safety, error boundaries, zero regressions, no wildcard file modifications."
            ),
            expected_output="Code review verdict: 'APPROVED' or 'REJECTED' with explicit reasons.",
            agent=reviewer,
        )

        qa_task = Task(
            description=(
                f"Execute automated test verification for {task_record.id}.\n"
                "Run backend or mobile tests as relevant to verify that all suites pass."
            ),
            expected_output="Test execution report with passed/failed assertion counts.",
            agent=qa,
        )

        return Crew(
            agents=[specialist, reviewer, qa],
            tasks=[impl_task, review_task, qa_task],
            process=Process.sequential,
            verbose=False,
            tracing=False,
        )
