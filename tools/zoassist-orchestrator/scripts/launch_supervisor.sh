#!/usr/bin/env bash
# ZoAssist Autonomous Orchestrator Launcher

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ORCHESTRATOR_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
VENV_PYTHON="${ORCHESTRATOR_DIR}/.venv/bin/python"

if [ ! -f "${VENV_PYTHON}" ]; then
  echo "Error: Virtual environment not found at ${VENV_PYTHON}"
  echo "Run ${SCRIPT_DIR}/install.sh first."
  exit 1
fi

export PYTHONPATH="${ORCHESTRATOR_DIR}:${PYTHONPATH:-}"
export CREWAI_TRACING_ENABLED=false
export CREWAI_TELEMETRY_OPT_OUT=true
export OTEL_SDK_DISABLED=true

"${VENV_PYTHON}" "${SCRIPT_DIR}/orchestrator.py" "$@"
