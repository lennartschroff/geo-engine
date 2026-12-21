"""Providers the answers name that are not on the competitor list.

Runs the app's own rule (missedCompetitors in app/monitor.js) through
scripts/missed_names.js, so the weekly check, the client check and the app
suggest the same names; nothing to keep in sync. A name counts when it is
emphasised in at least two answers and looks like a name: a legal form, a
capital inside the word ("ToysReloved"), letters and digits, or a cited site
with that name. Returns [] when Node is not installed.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "missed_names.js"


def missed_names(rows: list[dict], brand: list[str], competitors: list[str],
                 exclude: list[str] | None = None) -> list[dict]:
    """rows: question_id, engine, timestamp, answer_text, cited_urls (domains), variant."""
    node = shutil.which("node")
    if not node or not rows:
        return []
    payload = json.dumps({"rows": rows, "brand": brand, "competitors": competitors, "exclude": exclude or []})
    try:
        out = subprocess.run([node, str(SCRIPT)], input=payload, capture_output=True, text=True,
                             timeout=60, check=True).stdout
    except (subprocess.SubprocessError, OSError):
        return []
    return json.loads(out or "[]")
