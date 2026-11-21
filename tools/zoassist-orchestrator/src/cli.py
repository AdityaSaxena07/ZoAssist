"""ZoAssist Orchestrator Command-Line Interface.

Provides operational commands:
- start: Start background supervisor daemon
- stop: Stop running daemon
- status: Inspect live orchestration status table
- cycle: Execute a single bounded execution cycle
- validate: Run capability validation suite
- run-internal: Internal daemon execution loop
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
from pathlib import Path
import click
from rich.console import Console
from rich.table import Table

from .loop import AutonomousLoop
from .models import OrchestratorStatus, TaskRecord, TaskStatus
from .state_store import StateStore
from .supervisor import ProcessSupervisor

console = Console()
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")


@click.group()
def main():
    """ZoAssist CrewAI Autonomous Orchestrator CLI."""
    pass


@main.command()
@click.option("--max-cycles", type=int, default=None, help="Maximum number of cycles before stopping")
def start(max_cycles: int | None):
    """Start the autonomous engineering supervisor daemon in the background."""
    supervisor = ProcessSupervisor()
    pid = supervisor.is_running()
    if pid:
        console.print(f"[bold yellow]Orchestrator supervisor is already running[/bold yellow] (PID: {pid})")
        return

    try:
        new_pid = supervisor.start_daemon(max_cycles=max_cycles)
        console.print(f"[bold green]✔ Orchestrator supervisor launched successfully[/bold green] (PID: {new_pid})")
        console.print(f"Logs: [cyan]{supervisor.log_file}[/cyan]")
    except Exception as e:
        console.print(f"[bold red]Failed to start orchestrator supervisor:[/bold red] {e}")
        sys.exit(1)


@main.command()
def stop():
    """Stop the running background supervisor daemon."""
    supervisor = ProcessSupervisor()
    pid = supervisor.is_running()
    if not pid:
        console.print("[yellow]No active orchestrator supervisor is currently running.[/yellow]")
        return

    console.print(f"Stopping orchestrator supervisor (PID: {pid})...")
    supervisor.stop_daemon()
    console.print("[bold green]✔ Orchestrator supervisor stopped gracefully.[/bold green]")


@main.command()
def status():
    """Display live orchestration status, active task, and metrics."""
    supervisor = ProcessSupervisor()
    summary = supervisor.get_status_summary()

    table = Table(title="ZoAssist Autonomous Engineering Orchestrator Status")
    table.add_column("Property", style="cyan", no_wrap=True)
    table.add_column("Value", style="magenta")

    table.add_row("System", summary["system"])
    table.add_row("Version", summary["version"])
    status_style = "green" if summary["supervisor_status"] == "RUNNING" else "yellow"
    table.add_row("Daemon Status", f"[{status_style}]{summary['supervisor_status']}[/{status_style}]")
    table.add_row("Internal State", summary["state_status"])
    table.add_row("PID", str(summary["pid"]) if summary["pid"] else "N/A")
    table.add_row("Cycle Index", str(summary["cycle_index"]))
    table.add_row("Active Task", summary["active_task_id"] or "None (Idle)")
    table.add_row("Completed Tasks", str(summary["completed_tasks_count"]))
    table.add_row("Blocked Tasks", str(summary["blocked_tasks_count"]))
    table.add_row("Failed Tasks", str(summary["failed_tasks_count"]))
    table.add_row("Default Model", summary["active_model"])
    table.add_row("Last Checkpoint", summary["last_checkpoint"])
    table.add_row("Log File", summary["log_file"])
    if summary["last_error"]:
        table.add_row("Last Error", f"[red]{summary['last_error']}[/red]")

    console.print(table)


@main.command()
def cycle():
    """Execute a single bounded cycle of the autonomous engineering loop."""
    console.print("[bold blue]Executing single autonomous engineering cycle...[/bold blue]")
    loop = AutonomousLoop()
    processed = loop.run_single_cycle()
    if processed:
        console.print("[bold green]✔ Cycle completed successfully.[/bold green]")
    else:
        console.print("[yellow]Cycle finished. No eligible task to process.[/yellow]")


@main.command()
@click.option("--max-cycles", type=int, default=None)
def run_internal(max_cycles: int | None):
    """Internal runner for daemon process."""
    loop = AutonomousLoop(max_cycles=max_cycles)

    def handle_signal(sig, frame):
        loop.should_stop = True

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    loop.run_loop(poll_interval_seconds=5)


@main.command()
def validate():
    """Run full capability validation suite."""
    console.print("[bold cyan]Running ZoAssist Orchestrator Capability Validation...[/bold cyan]")
    from .test_suite import run_validation
    success = run_validation()
    if success:
        console.print("[bold green]✔ All capability validation tests PASSED.[/bold green]")
    else:
        console.print("[bold red]✖ Capability validation encountered failures.[/bold red]")
        sys.exit(1)


if __name__ == "__main__":
    main()
