"""ZoAssist 13-Agent Roster Factory (Section 4)."""

import os
from pathlib import Path
from typing import Dict
import yaml

from crewai import Agent

from .llm_router import ZoAssistLLM
from .tools.file_tools import read_zoassist_file, write_zoassist_file
from .tools.git_tools import git_safe_stage_and_commit, git_status_check
from .tools.test_tools import run_backend_tests, run_mobile_tests
from .tools.research_tools import query_code_graph, search_reference_apks, inspect_dispatch_rules
from .tools.claude_fallback_tool import invoke_claude_specialist_fallback

CONFIG_PATH = Path(__file__).resolve().parent.parent / "config" / "agents.yaml"


class AgentFactory:
    """Instantiates the 13 specialized ZoAssist agents equipped with appropriate tools."""

    def __init__(self, llm: ZoAssistLLM):
        self.llm = llm
        self.config = self._load_config()

    def _load_config(self) -> Dict[str, dict]:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            return yaml.safe_load(f)

    def create_agent(self, agent_name: str) -> Agent:
        cfg = self.config.get(agent_name)
        if not cfg:
            raise ValueError(f"Agent role '{agent_name}' not defined in agents.yaml")

        tools = self._get_tools_for_agent(agent_name)

        return Agent(
            role=cfg["role"],
            goal=cfg["goal"],
            backstory=cfg["backstory"],
            llm=self.llm,
            tools=tools,
            verbose=False,
            allow_delegation=False,  # Single-writer invariant: avoid uncontrolled delegation
        )

    def _get_tools_for_agent(self, agent_name: str) -> list:
        # Tool assignment matrix strictly matching agent mandate
        if agent_name == "chief_orchestrator":
            return [read_zoassist_file, git_status_check, inspect_dispatch_rules]
        elif agent_name == "reference_analyst":
            return [read_zoassist_file, search_reference_apks, query_code_graph]
        elif agent_name == "feature_gap_analyst":
            return [read_zoassist_file, search_reference_apks]
        elif agent_name in ("backend_engineer", "admin_web_engineer"):
            return [read_zoassist_file, write_zoassist_file, run_backend_tests, invoke_claude_specialist_fallback]
        elif agent_name == "mobile_engineer":
            return [read_zoassist_file, write_zoassist_file, run_mobile_tests, invoke_claude_specialist_fallback]
        elif agent_name == "database_architect":
            return [read_zoassist_file, write_zoassist_file, inspect_dispatch_rules]
        elif agent_name == "code_reviewer":
            return [read_zoassist_file, git_status_check]
        elif agent_name in ("reference_qa", "device_compatibility_qa"):
            return [read_zoassist_file, run_mobile_tests, search_reference_apks]
        elif agent_name in ("application_qa", "integration_api_test_engineer"):
            return [read_zoassist_file, run_backend_tests, run_mobile_tests]
        elif agent_name == "security_performance_engineer":
            return [read_zoassist_file, run_backend_tests, inspect_dispatch_rules]
        return [read_zoassist_file]
