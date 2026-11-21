#!/usr/bin/env python3
"""ZoAssist CrewAI Orchestrator Runner Script."""

import sys
from pathlib import Path

# Ensure orchestrator package root is in sys.path
ORCHESTRATOR_ROOT = Path(__file__).resolve().parent.parent
if str(ORCHESTRATOR_ROOT) not in sys.path:
    sys.path.insert(0, str(ORCHESTRATOR_ROOT))

from src.cli import main

if __name__ == "__main__":
    main()
