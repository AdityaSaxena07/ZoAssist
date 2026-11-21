"""Research and reference intelligence tools for ZoAssist agents (Section 8)."""

import os
import subprocess
from pathlib import Path
from crewai.tools import tool

ZOASSIST_ROOT = Path(os.environ.get("ZOASSIST_ROOT", "/Users/saxena/Downloads/ZoAssist-main")).resolve()


@tool("query_code_graph")
def query_code_graph(question: str) -> str:
    """Query the ZoAssist graphify knowledge graph for architecture and code relationships.

    Args:
        question: Question about codebase or architecture
    """
    try:
        res = subprocess.run(
            ["graphify", "query", question],
            cwd=ZOASSIST_ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        return res.stdout or res.stderr or "No graph relationships found."
    except Exception as e:
        return f"Error querying graphify: {e}"


@tool("search_reference_apks")
def search_reference_apks(query: str, app_name: str = "all") -> str:
    """Search decompiled Pronto and Snabbit reference APK source trees for features and patterns.

    Args:
        query: Search term (e.g. 'concentric', 'dispatch', 'otp', 'rating')
        app_name: 'pronto', 'snabbit', or 'all'
    """
    base_dir = ZOASSIST_ROOT / "reference-apk" / "extracted"
    if not base_dir.exists():
        return "Reference APK extraction directory does not exist."

    search_dir = base_dir
    if app_name.lower() == "pronto":
        search_dir = base_dir / "pronto"
    elif app_name.lower() == "snabbit":
        search_dir = base_dir / "snabbit"

    try:
        res = subprocess.run(
            ["grep", "-rnI", "-m", "10", query, str(search_dir)],
            capture_output=True,
            text=True,
            timeout=20,
        )
        lines = res.stdout.strip().split("\n")[:15]
        return "\n".join(lines) if lines and lines[0] else f"No matches found for '{query}' in {app_name} reference files."
    except Exception as e:
        return f"Error searching reference APKs: {e}"


@tool("inspect_dispatch_rules")
def inspect_dispatch_rules() -> str:
    """Returns authoritative ZoAssist instant dispatch and scheduled slot architecture rules (Section 8)."""
    return """
ZOASSIST DISPATCH SYSTEM ARCHITECTURAL SPECIFICATION:

1. Instant Dispatch Engine:
   - Worker Discovery: Geospatial indexing (H3 / 2dsphere $near query with maxDistance).
   - Candidate Filtering: isOnline=true, verificationStatus='APPROVED', active duty shift.
   - Concentric Expansion: Ring 1 (<3km, 45s) -> Ring 2 (3-7km, 45s) -> Ring 3 (7-15km, 45s).
   - Offer Fan-Out & Atomic Claim: Compare-And-Set (CAS) via MongoDB findOneAndUpdate({ _id, assignedPartner: null }).
   - Concurrency Defense: Code E11000 duplicate key protection; only 1 specialist can accept.
   - Doorstep Privacy Masking: Flat/house number, phone, gate instructions hidden until status=ARRIVED.
   - Dual-OTP Handover: startOtp verification required before IN_PROGRESS; endOtp required before COMPLETED.
   - 80/20 Revenue Split: Worker receives 80% of subtotal + 80% extensions + ₹50 incentive (>=₹300) minus 1% Section 194-O TDS.

2. Scheduled Bookings Engine:
   - Slot Capacity: AvailabilitySlot per date/time/serviceArea. Atomic decrement of capacityRemaining.
   - Idempotency & TTL: 10-minute abandoned slot TTL sweeper (reclaims unconfirmed inventory).
   - Multi-Visit Pass: Atomic pass visit decrement on booking; full visit restoration on cancellation.
   - Cross-Platform Sync: Customer App <-> Admin Console <-> Worker App real-time reflection.
"""
