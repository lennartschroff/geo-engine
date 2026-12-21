"""Which assistant answers which question, and how often.

Not every question needs every assistant every week. A plan per target
(assistants.json, written by scripts/import_target.py from target.json) says
how often each assistant is asked: "weekly", "monthly" (only in the first
check of a month, the first seven days) or "off". A question can also name
its own assistants ("engines": ["gemini", "gpt"]); the plan still applies to
them. Both are optional: without them every enabled assistant answers every
question, as before.

app/monitor.js mirrors engines_for(); change both together.
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

ENGINES = ("claude", "gpt", "gemini")
CADENCES = ("weekly", "monthly", "off")
FILENAME = "assistants.json"


def clean_plan(value) -> dict[str, str]:
    """{"claude": "monthly", ...} with known assistants and cadences only."""
    if not isinstance(value, dict):
        return {}
    return {e: value[e] for e in ENGINES if value.get(e) in CADENCES}


def clean_engines(value) -> list[str] | None:
    """A question's own assistants, in the usual order; None when it names none."""
    if not isinstance(value, list):
        return None
    picked = [e for e in ENGINES if e in value]
    return picked or None


def load_plan(target_dir: Path) -> dict[str, str]:
    path = Path(target_dir) / FILENAME
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    return clean_plan(data.get("plan") if isinstance(data, dict) else None)


def due(cadence: str, today: date) -> bool:
    if cadence == "off":
        return False
    if cadence == "monthly":
        return today.day <= 7  # the first weekly check of the month
    return True


def engines_for(question: dict, engines: list[str], plan: dict[str, str], today: date) -> list[str]:
    """The assistants that answer this question in a check on `today`."""
    own = clean_engines(question.get("engines"))
    return [e for e in engines if (own is None or e in own) and due(plan.get(e, "weekly"), today)]
