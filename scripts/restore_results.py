"""Bring back last week's database before a check (.github/workflows/monitoring.yml).

Every check extends the database of the check before, which GitHub keeps as
the artifact `monitoring-results[-<client>]`. This takes the newest one stored
under that name, whatever the result of its run: with several clients one
failing client marks the whole run as failed, and reading only successful runs
dropped that week's answers of all the others.

If a stored database exists but can't be downloaded, it stops with an error.
The check then asks nothing and stores nothing, so it neither costs money nor
replaces the history with a shorter one. Starting the run again is enough.
A damaged file is skipped with a warning; if all are damaged, it stops as well
(restore a backup, docs/WEEKLY_CHECKS.md section 10). With no stored database at all,
scripts/restore_history.py tells a first run from a lost history.

Writes `backup_due` and `backup_name` for the monthly backup to $GITHUB_OUTPUT.
Uses the GitHub CLI (GH_TOKEN); never calls an assistant.

    python3 scripts/restore_results.py --repo OWNER/REPO --results monitoring-results-acme
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from scripts import restore_history as rh  # noqa: E402

PAUSES = (5, 20)  # seconds before the second and third try
DB = "runs.sqlite"
CRAWLS = ("crawl-*.json", "site-checks-*.json")  # last week's website crawl, so it runs at most once a week

Run = Callable[[list[str]], str]


class RestoreError(Exception):
    """GitHub has (or may have) a stored database, but it can't be fetched now."""


def gh(args: list[str]) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def patient(run: Run, args: list[str], what: str, sleep: Callable[[float], None]) -> str:
    for pause in (*PAUSES, None):
        try:
            return run(args)
        except (subprocess.CalledProcessError, OSError):
            if pause is None:
                raise RestoreError(f"previous results: can't {what} after {len(PAUSES) + 1} tries") from None
            sleep(pause)
    raise AssertionError("unreachable")


def artifacts(repo: str, name: str, run: Run, sleep: Callable[[float], None]) -> list[dict]:
    """Everything ever stored under this exact name, expired ones included."""
    text = patient(run, ["api", f"repos/{repo}/actions/artifacts?name={name}&per_page=100"], f"list {name}", sleep)
    return rh.parse_artifacts(text)


def usable(db: Path) -> bool:
    if not db.is_file():
        return False
    try:
        conn = sqlite3.connect(db)
        try:
            return conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        finally:
            conn.close()
    except sqlite3.DatabaseError:
        return False


def restore(repo: str, stored: list[dict], own_run: str, root: Path, run: Run, sleep: Callable[[float], None]) -> bool:
    """Puts the newest usable database (and crawl files) in place. False when none is stored."""
    live = [a for a in stored if not a.get("expired") and str(a["workflow_run"]["id"]) != own_run]
    for a in sorted(live, key=lambda a: a["created_at"], reverse=True):
        source = str(a["workflow_run"]["id"])
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "stored"

            def download(args: list[str], folder: Path = folder) -> str:
                shutil.rmtree(folder, ignore_errors=True)  # gh won't overwrite what a broken try left
                return run(args)

            patient(download, ["run", "download", source, "--repo", repo, "--name", a["name"], "--dir", str(folder)],
                    f"download {a['name']} of run {source}", sleep)
            if not usable(folder / DB):
                print(f"::warning::The database stored by run {source} is damaged; trying the one before.")
                continue
            (root / "monitoring").mkdir(exist_ok=True)
            (root / "data").mkdir(exist_ok=True)
            shutil.copy(folder / DB, root / "monitoring" / DB)
            for pattern in CRAWLS:
                for f in folder.glob(pattern):
                    shutil.copy(f, root / "data" / f.name)
            print(f"Restored the database of run {source} ({a['created_at'][:10]}).")
            return True
    if live:
        raise RestoreError("previous results: every stored database is damaged")
    return False


def report_missing(repo: str, results: str, stored: list[dict], today: datetime.date, run: Run,
                   sleep: Callable[[float], None]) -> None:
    """First run: one quiet line. Lost history: a warning, with the newest backup if there is one."""
    if rh.classify(stored, results, restored=False) == "first":
        print("No previous database found -- starting a new one.")
        return
    backups: list[dict] = []
    year, month = today.year, today.month
    for _ in range(14):  # backups are kept 400 days
        backups += artifacts(repo, rh.backup_name(results, f"{year}-{month:02d}"), run, sleep)
        year, month = (year, month - 1) if month > 1 else (year - 1, 12)
    message = rh.lost_message(stored + backups, results, f"{today:%Y-%m}")
    print(f"::warning::{message}")
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as f:
            f.write(f"### Warning: history lost\n\n{message}\n")


def main(argv: list[str] | None = None, run: Run = gh, sleep: Callable[[float], None] = time.sleep) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    p.add_argument("--results", default=os.environ.get("RESULTS", rh.RESULTS_PREFIX), help="name of the artifact")
    p.add_argument("--today", help="YYYY-MM-DD, default: today (UTC)")
    p.add_argument("--root", type=Path, default=ROOT, help=argparse.SUPPRESS)
    a = p.parse_args(argv)
    today = datetime.date.fromisoformat(a.today) if a.today else datetime.datetime.now(datetime.UTC).date()
    month = f"{today:%Y-%m}"
    backup = rh.backup_name(a.results, month)
    try:
        stored = artifacts(a.repo, a.results, run, sleep)
        if not restore(a.repo, stored, os.environ.get("GITHUB_RUN_ID", ""), a.root, run, sleep):
            report_missing(a.repo, a.results, stored, today, run, sleep)
        due = rh.backup_due(artifacts(a.repo, backup, run, sleep), a.results, month)
    except RestoreError as e:
        print(f"::error::{e}. Nothing was asked and nothing stored; start the run again.")
        return 1
    if out := os.environ.get("GITHUB_OUTPUT"):
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"backup_due={json.dumps(due)}\nbackup_name={backup}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
