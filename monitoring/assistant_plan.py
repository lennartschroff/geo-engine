"""Which assistant answers which question, and how often.

Not every question needs every assistant every week. A plan per target
(assistants.json, written by scripts/import_target.py from target.json) says
how often each assistant is asked: "weekly", "monthly" (only in the first
check of a month, the first seven days) or "off". A question can also name
its own assistants ("engines": ["gemini", "gpt"]); the plan still applies to
them. Both are optional: without them every enabled assistant answers every
question, as before.

On top of that the plan adjusts itself from the answers (settled()): when an
assistant gave the same result for a question in its last four checks (named or
not, own site linked or not), it is asked about that question only every four
weeks; once the result changes it is asked every week again. Key questions are
always asked, so before / after in proof mode stays comparable. Nobody has to
set anything; the manual plan is only an override.

app/monitor.js mirrors engines_for() and settled(); change both together.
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


STABLE_CHECKS = 4  # same result this many checks in a row ...
RECHECK_DAYS = 28  # ... then ask once every four weeks


def outcome(mentioned, cited_urls, domain: str) -> tuple[bool, bool]:
    """What counts as "the same result": named or not, own site linked or not."""
    d = (domain or "").lower().removeprefix("www.")
    own = bool(d) and any(str(u).lower().removeprefix("www.") == d or str(u).lower().endswith("." + d)
                          for u in (cited_urls or []))
    return bool(mentioned), bool(mentioned) and own


def settled(history: list[tuple[date, tuple]], today: date) -> bool:
    """True when the result has not changed in the last STABLE_CHECKS checks and the
    latest is less than RECHECK_DAYS old. `history`: (day, outcome) per check day of
    one question and assistant, oldest first."""
    if len(history) < STABLE_CHECKS:
        return False
    last = history[-STABLE_CHECKS:]
    if len({o for _, o in last}) != 1:
        return False
    return (today - history[-1][0]).days < RECHECK_DAYS


def engines_for(question: dict, engines: list[str], plan: dict[str, str], today: date,
                history: dict[str, list] | None = None) -> list[str]:
    """The assistants that answer this question in a check on `today`. `history`
    ({engine: [(day, outcome), ...]}) lets settled answers wait; key questions never do."""
    own = clean_engines(question.get("engines"))
    out = [e for e in engines if (own is None or e in own) and due(plan.get(e, "weekly"), today)]
    if history and not question.get("key"):
        out = [e for e in out if not settled(history.get(e) or [], today)]
    return out


def history_from_rows(rows, domain: str) -> dict[str, dict[str, list]]:
    """{question_id: {engine: [(day, outcome), ...]}} from stored answers: the main
    wording only (variant 0), the latest answer per check day, oldest first.
    rows: (question_id, engine, timestamp, mentioned, cited_urls as list, variant)."""
    latest: dict[tuple, tuple] = {}
    for qid, engine, ts, mentioned, cited, variant in rows:
        if variant:
            continue
        key = (qid, engine, str(ts)[:10])
        if key not in latest or str(ts) > latest[key][0]:
            latest[key] = (str(ts), outcome(mentioned, cited, domain))
    out: dict[str, dict[str, list]] = {}
    for (qid, engine, day), (_, o) in sorted(latest.items(), key=lambda kv: kv[0][2]):
        out.setdefault(qid, {}).setdefault(engine, []).append((date.fromisoformat(day), o))
    return out
