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


def default_plan(company_type) -> dict[str, str]:
    """The plan a new target starts with, when nobody set one: offers bought by
    private people ("consumer") ask only Claude, once a month. Mirrored by
    defaultPlan() in app/monitor.js."""
    return {"claude": "monthly"} if company_type == "consumer" else {}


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


def _get(row, key, default=None):
    try:
        return row[key]
    except (KeyError, IndexError):
        return default


def with_settled(rows: list, domain: str) -> list:
    """Rows for the weekly trend: the stored answers plus, for every check week in
    which a settled answer waited (see settled()), its last result again, marked
    "carried". Without that, a week would lose its steady answers (mostly "not
    named") and look better than it is. Original wording only; never for sources."""
    rows = list(rows)
    originals = [r for r in rows if not _get(r, "variant", 0)]
    hist = history_from_rows([(r["question_id"], r["engine"], r["timestamp"], r["mentioned"],
                               _cited_list(_get(r, "cited_urls")), 0) for r in originals], domain)

    def week(ts: str) -> str:
        iso = date.fromisoformat(str(ts)[:10]).isocalendar()
        return f"{iso.year}-W{iso.week:02d}"

    weeks: dict[str, str] = {}
    for r in rows:
        w = week(r["timestamp"])
        weeks[w] = max(weeks.get(w, ""), str(r["timestamp"]))
    present = {(r["question_id"], r["engine"], week(r["timestamp"])) for r in originals}
    by_pair: dict[tuple, list] = {}
    for r in sorted(originals, key=lambda r: str(r["timestamp"])):
        by_pair.setdefault((r["question_id"], r["engine"]), []).append(r)
    extra = []
    for (qid, engine), pair_rows in by_pair.items():
        for w, ts in sorted(weeks.items()):
            if (qid, engine, w) in present:
                continue
            day = date.fromisoformat(ts[:10])
            past = [h for h in hist[qid][engine] if h[0] < day]
            if not settled(past, day):
                continue
            prev = [r for r in pair_rows if str(r["timestamp"]) < ts][-1]
            extra.append({"question_id": qid, "engine": engine, "timestamp": ts, "mentioned": prev["mentioned"],
                          "variant": 0, "cited_urls": _get(prev, "cited_urls", "[]"), "carried": True})
    return rows + extra


def _cited_list(value) -> list:
    if isinstance(value, list):
        return value
    try:
        out = json.loads(value or "[]")
    except (TypeError, ValueError):
        return []
    return out if isinstance(out, list) else []
