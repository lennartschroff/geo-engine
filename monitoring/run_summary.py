"""Markdown summary of the latest monitoring run, for the GitHub run page.

Reads monitoring/runs.sqlite (read-only) and data/monitoring_settings.json and
prints Markdown: per assistant the answers, answers with sources, models and
the estimated cost, the budget cap, and a clear "Missing" line for assistants
that are switched on in the settings but gave no answer in this run. The
workflow appends it to $GITHUB_STEP_SUMMARY (docs/WEEKLY_CHECKS.md).

No API keys, no network, no calls: it only does arithmetic on stored rows.
It never fails the job: problems are printed as a note and the exit code is 0.

    python monitoring/run_summary.py [--db PATH] [--settings PATH] [--client NAME] [--max-age-hours N]
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from monitoring.cost_estimate import estimate_cost  # noqa: E402
from monitoring.missed_names import missed_names  # noqa: E402
from monitoring.run_list import load_run_list  # noqa: E402
from monitoring.seasons import changes, load_occasions  # noqa: E402

DB_PATH = ROOT / "monitoring" / "runs.sqlite"
SETTINGS_PATH = ROOT / "data" / "monitoring_settings.json"
ENGINE_LABEL = {"claude": "Claude", "gpt": "ChatGPT", "gemini": "Gemini"}
# One run takes well under an hour (job timeout 60 min); rows written within
# this window of the newest row belong to the same run.
RUN_WINDOW = timedelta(hours=3)


def parse_ts(value: str) -> datetime:
    ts = datetime.fromisoformat(value)
    return ts if ts.tzinfo else ts.replace(tzinfo=UTC)


def latest_run_rows(db: Path) -> list[sqlite3.Row]:
    """Rows of the latest run: everything within RUN_WINDOW of the newest timestamp."""
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT engine, model, timestamp, cited_urls FROM runs").fetchall()
    finally:
        conn.close()
    if not rows:
        return []
    newest = max(parse_ts(r["timestamp"]) for r in rows)
    return [r for r in rows if newest - parse_ts(r["timestamp"]) <= RUN_WINDOW]


def has_sources(cited: str | None) -> bool:
    try:
        return bool(json.loads(cited or "[]"))
    except (TypeError, ValueError):
        return False


def engine_cost(engine: str, answers: int, cfg: dict) -> float:
    """Estimated USD for `answers` answers, with the same per-call assumptions as monitoring/run.py."""
    if answers == 0:
        return 0.0
    if engine == "gemini" and cfg.get("free_tier"):
        return 0.0
    if engine == "claude":
        searches = cfg.get("max_searches", 2)
        tokens = (15000 if searches else 300, 1000)
    elif engine == "gpt":
        searches, tokens = 2, (15000, 2000)
    else:
        searches, tokens = 0, (2000 if cfg.get("grounding") else 100, 800)
    return estimate_cost(answers, [engine], 1, tokens[0], tokens[1], searches).total_usd


def seasonal_lines(settings: dict, today: date) -> list[str]:
    """Lines for seasonal questions that started or paused in the last 7 days.
    Empty when there are none (or no question list can be read)."""
    data_dir = ROOT / (settings.get("target") or "data")
    try:
        questions = load_run_list(data_dir)
        if questions is None:
            questions = json.loads((data_dir / "questions.json").read_text(encoding="utf-8"))
        started, paused = changes(questions, today, load_occasions())
    except (OSError, ValueError, KeyError):
        return []
    lines = []
    for label, qs in (("Seasonal questions started", started), ("Seasonal questions paused", paused)):
        if qs:
            lines.append(f"**{label} this week:** " + "; ".join(f"{q['id']} ({q['season']['occasion']})" for q in qs))
    return lines


def missed_lines(db: Path, settings: dict) -> list[str]:
    """Providers the latest answers name that are not on the competitor list (monitoring/missed_names.py)."""
    data_dir = ROOT / (settings.get("target") or "data")
    try:
        brand = json.loads((data_dir / "brand.json").read_text(encoding="utf-8"))
        competitors = json.loads((data_dir / "competitors.json").read_text(encoding="utf-8")).get("names", [])
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        try:
            cols = {r[1] for r in conn.execute("PRAGMA table_info(runs)")}
            variant = "variant" if "variant" in cols else "0"
            raw = conn.execute(f"SELECT question_id, engine, timestamp, answer_text, cited_urls, {variant} FROM runs"
                               ).fetchall()
        finally:
            conn.close()
    except (OSError, ValueError, sqlite3.Error):
        return []
    rows = [{"question_id": q, "engine": e, "timestamp": t, "answer_text": a or "",
             "cited_urls": json.loads(c or "[]"), "variant": v or 0} for q, e, t, a, c, v in raw]
    names = missed_names(rows, [brand.get("name", ""), *brand.get("aliases", [])], competitors)
    if not names:
        return []
    listed = ", ".join(f"{n['name']} ({n['answers']} answers)" for n in names)
    return [f"**Named in the answers, not on your competitor list:** {listed}. Add the real competitors "
            "(in the app: Settings, then save the setup for GitHub again) so they count."]


def summarize(rows, settings: dict, client: str = "", today: date | None = None) -> str:
    title = "## Monitoring run" + (f": {client}" if client else "")
    configured = [e for e, cfg in settings.get("engines", {}).items() if cfg.get("enabled")]
    per: dict[str, dict] = {}
    for r in rows:
        d = per.setdefault(r["engine"], {"answers": 0, "sourced": 0, "models": set()})
        d["answers"] += 1
        d["sourced"] += has_sources(r["cited_urls"])
        d["models"].add(r["model"])
    lines = [title, ""]
    if not rows:
        lines.append("No run found in this job: no answers were stored, so nothing to summarize.")
        return "\n".join(lines) + "\n"
    newest = max(parse_ts(r["timestamp"]) for r in rows)
    lines += [f"Latest answer: {newest:%Y-%m-%d %H:%M} UTC", "",
              "| Assistant | Answers | With sources | Model | Est. cost |", "| --- | --- | --- | --- | --- |"]
    total = 0.0
    for engine in [*configured, *sorted(set(per) - set(configured))]:
        d = per.get(engine)
        if not d:
            lines.append(f"| {ENGINE_LABEL.get(engine, engine)} | 0 | 0 | - | $0.00 |")
            continue
        cost = engine_cost(engine, d["answers"], settings.get("engines", {}).get(engine, {}))
        total += cost
        lines.append(f"| {ENGINE_LABEL.get(engine, engine)} | {d['answers']} | {d['sourced']} | "
                     f"{', '.join(sorted(d['models']))} | ${cost:.2f} |")
    budget = settings.get("budget", {}).get("max_usd_per_run")
    cap = f" of a ${budget:.2f} cap per run" if isinstance(budget, int | float) else ""
    lines += ["", f"Estimated cost: **${total:.2f}**{cap} (an estimate, not a bill; "
              "Gemini free tier counts as $0).", ""]
    missing = [e for e in configured if e not in per]
    for e in missing:
        lines.append(f"**Missing: {ENGINE_LABEL.get(e, e)}** gave no answer in this run (key missing or calls failed).")
    if missing:
        lines.append("")
    seasonal = seasonal_lines(settings, today or datetime.now(UTC).date())
    if seasonal:
        lines += [*seasonal, ""]
    return "\n".join(lines)


def build(db: Path, settings_path: Path, client: str = "", max_age_hours: float | None = None,
          now: datetime | None = None) -> str:
    try:
        settings = json.loads(settings_path.read_text(encoding="utf-8"))
        rows = latest_run_rows(db) if db.exists() else []
    except (OSError, ValueError, sqlite3.Error) as e:
        return f"## Monitoring run\n\nNo summary: {e}\n"
    if rows and max_age_hours is not None:
        newest = max(parse_ts(r["timestamp"]) for r in rows)
        if (now or datetime.now(UTC)) - newest > timedelta(hours=max_age_hours):
            rows = []  # the newest rows are from an earlier run: this job stored nothing
    text = summarize(rows, settings, client)
    missed = missed_lines(db, settings) if rows else []
    return text + ("\n".join(missed) + "\n" if missed else "")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--db", type=Path, default=DB_PATH)
    p.add_argument("--settings", type=Path, default=SETTINGS_PATH)
    p.add_argument("--client", default="")
    p.add_argument("--max-age-hours", type=float, default=None,
                   help="treat rows older than this as 'no run' (the workflow passes 3)")
    args = p.parse_args(argv)
    try:
        print(build(args.db, args.settings, args.client, args.max_age_hours))
    except Exception as e:  # never fail the job over a summary
        print(f"## Monitoring run\n\nNo summary: {e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
