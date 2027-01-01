"""What the checks cost per client and month: an estimate, not a bill.

Adds up the stored answers of every client and prices them like the run summary
(engine_cost in monitoring/run_summary.py), so the numbers on the run page and
here agree. Every stored answer counts, rephrasings too; failed calls are not
stored and not included. Older months are priced with today's settings and prices.

    python3 scripts/client_costs.py results/          # one monitoring-results-<client>/ per client
    python3 scripts/client_costs.py results/ --csv > costs.csv

The folder holds the downloaded artifacts (docs/CLIENTS.md); runs.sqlite directly
in it works too. Without a folder: results/, else the local monitoring/runs.sqlite.
No network, no API calls.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import sqlite3
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from monitoring.run_summary import ENGINE_LABEL, engine_cost  # noqa: E402

PREFIX = "monitoring-results"
DEFAULT = "default"  # a repository without clients/ (scripts/list_clients.py)
DB = "runs.sqlite"


def find_databases(results: Path, clients_dir: Path) -> dict[str, Path | None]:
    """Client -> database, None for a client in clients/ whose results are not there."""
    found: dict[str, Path | None] = {p.stem.lower(): None for p in clients_dir.glob("*.json")}
    if (results / DB).is_file():
        found[DEFAULT] = results / DB
    for db in results.glob(f"{PREFIX}*/{DB}"):
        found[db.parent.name.removeprefix(PREFIX).removeprefix("-") or DEFAULT] = db
    return dict(sorted(found.items()))


def read_months(db: Path) -> dict[str, dict]:
    """month -> {"answers": {engine: n}, "weeks": ISO weeks with at least one answer}"""
    conn = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)
    try:
        rows = conn.execute("SELECT engine, substr(timestamp, 1, 10), COUNT(*) FROM runs GROUP BY 1, 2").fetchall()
    finally:
        conn.close()
    months: dict[str, dict] = {}
    for engine, day, n in rows:
        m = months.setdefault(day[:7], {"answers": {}, "weeks": set()})
        m["answers"][engine] = m["answers"].get(engine, 0) + n
        m["weeks"].add(date.fromisoformat(day).isocalendar()[:2])
    return months


def cost_rows(per_client: dict[str, dict[str, dict]], settings: dict) -> list[dict]:
    """One row per client and month; a client without answers in a month another client has gets zeros."""
    months = sorted({m for found in per_client.values() for m in found})
    out = []
    for client, found in per_client.items():
        for month in months:
            m = found.get(month, {"answers": {}, "weeks": set()})
            answers = {e: m["answers"].get(e, 0) for e in ENGINE_LABEL}
            usd = {e: engine_cost(e, n, settings.get("engines", {}).get(e, {})) for e, n in answers.items()}
            total = sum(usd.values())
            out.append({"client": client, "month": month, "answers": answers, "usd": usd, "total": total,
                        "per_week": total / len(m["weeks"]) if m["weeks"] else 0.0})
    return out


def to_markdown(rows: list[dict]) -> str:
    heads = ["Client", "Month", *ENGINE_LABEL.values(), "Total", "Per week"]
    lines = ["# Estimated cost per client and month", "", "| " + " | ".join(heads) + " |",
             "|" + " --- |" * len(heads)]
    for r in rows:
        cells = [f"{r['answers'][e]} answers, ${r['usd'][e]:.2f}" for e in ENGINE_LABEL]
        lines.append(f"| {r['client']} | {r['month']} | {' | '.join(cells)} | ${r['total']:.2f} "
                     f"| ${r['per_week']:.2f} |")
    lines += ["", "An estimate, not a bill: stored answers at today's settings and prices. "
              "Per week: the average over the weeks with a check."]
    return "\n".join(lines) + "\n"


def to_csv(rows: list[dict]) -> str:
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\n")
    w.writerow(["client", "month", *(f"{e}_{x}" for e in ENGINE_LABEL for x in ("answers", "usd_estimate")),
                "total_usd_estimate", "per_week_usd_estimate"])
    for r in rows:
        cells = [x for e in ENGINE_LABEL for x in (r["answers"][e], f"{r['usd'][e]:.2f}")]
        w.writerow([r["client"], r["month"], *cells, f"{r['total']:.2f}", f"{r['per_week']:.2f}"])
    return out.getvalue()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("results", nargs="?", type=Path, help="folder with the downloaded results (default: results/)")
    p.add_argument("--csv", action="store_true", help="print the table as CSV")
    p.add_argument("--root", type=Path, default=ROOT, help=argparse.SUPPRESS)
    args = p.parse_args(argv)
    results = args.results or args.root / "results"
    if args.results is None and not results.is_dir():
        results = args.root / "monitoring"
    settings = json.loads((args.root / "data" / "monitoring_settings.json").read_text(encoding="utf-8"))

    per_client = {}
    for client, db in find_databases(results, args.root / "clients").items():
        if db is None:
            print(f"{client}: no database in {results}, left out.", file=sys.stderr)
            continue
        try:
            per_client[client] = read_months(db)
        except (sqlite3.Error, ValueError) as e:
            print(f"{client}: can't read {db} ({e}), left out.", file=sys.stderr)
    rows = cost_rows(per_client, settings)
    if not rows:
        print(f"No stored answers found in {results}: download the results of a check first (docs/CLIENTS.md).",
              file=sys.stderr)
        return 0
    print(to_csv(rows) if args.csv else to_markdown(rows), end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
