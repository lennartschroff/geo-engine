"""One Markdown table across all clients, for the end of a weekly run.

Reads <root>/<folder>/monitoring_export.json (written by
scripts/export_monitoring.py) for every client folder. In the workflow the
folders are the downloaded artifacts "monitoring-results-<client>"; the
prefix is stripped to get the client name. Prints one row per client:
brand, week of the last check, share of answers naming the brand (cited +
mentioned) overall and per assistant, change against the previous check,
top competitor, calls and estimated cost of the last check, and a flag when
there was no new check this week.

The change uses the same rule as the app (CORE.intervalsOverlap): when the
95% ranges of the last two weeks overlap it shows "≈ ... not clear yet".

A client without a readable export (its job failed, so it uploaded nothing)
shows as "run failed"; --expected adds clients that have no folder at all.
No API calls, no keys; the cost is the planning estimate of monitoring/run.py
applied to the number of answers per assistant, not a bill.

Usage:
    python scripts/clients_summary.py results/ [--expected acme,beta] [--today 2026-12-07]
"""
from __future__ import annotations

import argparse
import datetime
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from monitoring.run import DEFAULT_ENGINE_CONFIG, estimate_run_cost, load_settings  # noqa: E402

PREFIX = "monitoring-results-"
EXPORT = "monitoring_export.json"
ENGINE_ORDER = ["claude", "gpt", "gemini"]
FAILED = "run failed"
HEADER = ["Client", "Brand", "Last check", "Named", *ENGINE_ORDER, "Change", "Top competitor",
          "Calls", "Est. cost", "Flag"]


def overlap(a: dict, b: dict) -> bool:
    """Same rule as intervalsOverlap in app/core.js."""
    return a["lo"] <= b["hi"] and b["lo"] <= a["hi"]


def iso_week(day: datetime.date) -> str:
    iso = day.isocalendar()
    return f"{iso.year}-W{iso.week:02d}"


def change(trend: list[dict]) -> str:
    """Last week against the one before; "–" without a previous check."""
    if len(trend) < 2:
        return "–"
    prev, now = trend[-2], trend[-1]
    diff = now["rate"] - prev["rate"]
    text = f"{diff:+d} pp" if diff else "0 pp"
    if overlap(prev, now):
        return f"≈ {text} · not clear yet" if diff else f"≈ {text}"
    return f"{'↑' if diff > 0 else '↓'} {text}"


def top_competitor(results: dict) -> str:
    names = Counter(r["competitor"] for r in results.values() if r.get("competitor"))
    if not names:
        return "–"
    return sorted(names.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]


def estimate_usd(per_engine_calls: dict[str, int]) -> float:
    """Planning estimate of monitoring/run.py for that many answers per assistant."""
    try:
        settings = load_settings().get("engines", {})
    except (OSError, ValueError):
        settings = {}
    cfgs = {e: {**DEFAULT_ENGINE_CONFIG[e], **settings.get(e, {})} for e in ENGINE_ORDER}
    total = 0.0
    for engine, calls in per_engine_calls.items():
        if engine in cfgs and calls:
            total += estimate_run_cost(calls, [engine], 1, cfgs)[0].total_usd
    return total


def summarize(name: str, export: dict, this_week: str) -> dict:
    trend = export.get("trend_ci") or []
    engines = export.get("trend_engines") or {}
    last = trend[-1] if trend else None
    per_engine_calls = {e: w[-1]["n"] for e, w in engines.items() if w and w[-1]["week"] == (last or {}).get("week")}
    brand = ((export.get("setup") or {}).get("brand") or {}).get("name") or "–"
    row = {
        "client": name, "brand": brand, "week": last["week"] if last else "–",
        "named": f"{last['rate']}%" if last else "–",
        "engines": {e: (f"{w[-1]['rate']}%" if w and last and w[-1]["week"] == last["week"] else "–")
                    for e in ENGINE_ORDER for w in [engines.get(e)]},
        "change": change(trend), "competitor": top_competitor(export.get("results") or {}),
        "calls": last["n"] if last else 0, "usd": estimate_usd(per_engine_calls),
        "flag": "" if last and last["week"] == this_week else "no new check this week",
        "failed": False,
    }
    if not last:
        row["flag"] = "no checks yet"
    return row


def failed_row(name: str) -> dict:
    return {"client": name, "failed": True, "flag": FAILED}


def collect(root: Path, expected: list[str], this_week: str) -> list[dict]:
    rows: dict[str, dict] = {}
    if root.is_dir():
        for folder in sorted(p for p in root.iterdir() if p.is_dir()):
            name = folder.name.removeprefix(PREFIX)
            try:
                export = json.loads((folder / EXPORT).read_text(encoding="utf-8"))
                rows[name] = summarize(name, export, this_week)
            except (OSError, ValueError, KeyError, TypeError):
                rows[name] = failed_row(name)
    for name in expected:
        rows.setdefault(name, failed_row(name))
    return [rows[k] for k in sorted(rows)]


def cells(row: dict) -> list[str]:
    if row["failed"]:
        return [row["client"], *["–"] * (len(HEADER) - 2), FAILED]
    return [row["client"], row["brand"], row["week"], row["named"], *(row["engines"][e] for e in ENGINE_ORDER),
            row["change"], row["competitor"], str(row["calls"]), f"${row['usd']:.2f}", row["flag"] or "–"]


def table(rows: list[dict]) -> str:
    if not rows:
        return "No client results found.\n"
    lines = ["| " + " | ".join(HEADER) + " |", "|" + "---|" * len(HEADER)]
    lines += ["| " + " | ".join(c.replace("|", "\\|") for c in cells(r)) + " |" for r in rows]
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root", help="Folder with one sub-folder per client (monitoring-results-<client>)")
    ap.add_argument("--expected", default="", help="Comma-separated client names; one without results shows as failed")
    ap.add_argument("--today", help="YYYY-MM-DD, default: today (UTC)")
    args = ap.parse_args()
    today = datetime.date.fromisoformat(args.today) if args.today else datetime.datetime.now(datetime.UTC).date()
    expected = [n for n in args.expected.split(",") if n]
    print(table(collect(Path(args.root), expected, iso_week(today))), end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
