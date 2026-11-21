#!/usr/bin/env bash
# ZoAssist CrewAI Orchestrator Environment Installer & Verifier

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ORCHESTRATOR_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
VENV_DIR="${ORCHESTRATOR_DIR}/.venv"
PYTHON_SYS="${PYTHON_SYS:-/opt/homebrew/bin/python3.13}"

echo "=== ZoAssist CrewAI Orchestrator Setup ==="

if [ ! -x "${PYTHON_SYS}" ]; then
  echo "Warning: ${PYTHON_SYS} not found, falling back to python3"
  PYTHON_SYS="$(command -v python3)"
fi

echo "Using Python: ${PYTHON_SYS} ($(${PYTHON_SYS} --version))"

if [ ! -d "${VENV_DIR}" ]; then
  echo "Creating virtual environment at ${VENV_DIR}..."
  "${PYTHON_SYS}" -m venv "${VENV_DIR}"
fi

echo "Upgrading pip and installing pinned dependencies..."
"${VENV_DIR}/bin/pip" install --upgrade pip
"${VENV_DIR}/bin/pip" install -r "${ORCHESTRATOR_DIR}/requirements.txt"

echo "Verifying installation with test suite..."
export PYTHONPATH="${ORCHESTRATOR_DIR}"
"${VENV_DIR}/bin/python" "${SCRIPT_DIR}/orchestrator.py" validate

echo "=== ZoAssist CrewAI Orchestrator Setup Completed Successfully ==="
