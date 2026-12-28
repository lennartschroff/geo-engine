"""Tests for scripts/restore_results.py: no week of answers gets lost."""
import datetime
import json
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from scripts import report_run_failure  # noqa: E402
from scripts import restore_results as rr  # noqa: E402

NAME = "monitoring-results-acme"


def make_db(path, answers):
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE runs (answer TEXT)")
    conn.executemany("INSERT INTO runs VALUES (?)", [(a,) for a in answers])
    conn.commit()
    conn.close()


def answers(path):
    conn = sqlite3.connect(path)
    rows = [r[0] for r in conn.execute("SELECT answer FROM runs")]
    conn.close()
    return rows


class GitHub:
    """Artifacts by name: (run id, date, answers | None for a damaged file | "expired")."""

    def __init__(self, artifacts, broken_tries=0):
        self.artifacts, self.broken_tries, self.calls = artifacts, broken_tries, []

    def __call__(self, args):
        self.calls.append(args)
        if args[0] == "api":
            name = args[1].split("name=")[1].split("&")[0]
            stored = [{"name": name, "expired": what == "expired", "created_at": f"{day}T05:00:00Z",
                       "workflow_run": {"id": i}} for i, day, what in self.artifacts.get(name, [])]
            return json.dumps({"artifacts": stored})
        folder = Path(args[args.index("--dir") + 1])
        folder.mkdir(parents=True)  # like gh: fails when the folder of a broken try is still there
        if self.broken_tries:
            self.broken_tries -= 1
            raise subprocess.CalledProcessError(1, "gh")
        what = next(w for i, _, w in self.artifacts[args[args.index("--name") + 1]] if str(i) == args[2])
        if what is None:
            (folder / "runs.sqlite").write_bytes(b"SQLite format 3\0 cut off" * 50)
        else:
            make_db(folder / "runs.sqlite", what)
            (folder / "crawl-2026-12-21.json").write_text("{}")
        return ""


@pytest.fixture
def go(tmp_path, monkeypatch, capsys):
    out, summary = tmp_path / "out", tmp_path / "summary"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setenv("GITHUB_RUN_ID", "99")

    def run(github):
        code = rr.main(["--repo", "o/r", "--results", NAME, "--today", "2026-12-28", "--root", str(tmp_path)],
                       run=github, sleep=lambda s: None)
        return code, capsys.readouterr().out, tmp_path / "monitoring" / "runs.sqlite"

    run.output = lambda: out.read_text() if out.exists() else ""
    run.summary = lambda: summary.read_text() if summary.exists() else ""
    return run


def test_newest_database_wins_whatever_the_result_of_its_run(go, tmp_path):
    # Run 2 failed for another client; its artifact for this client is complete.
    code, out, db = go(GitHub({NAME: [(1, "2026-12-14", ["w1"]), (2, "2026-12-21", ["w1", "w2"])]}))
    assert code == 0 and answers(db) == ["w1", "w2"]
    assert (tmp_path / "data" / "crawl-2026-12-21.json").exists()
    assert "backup_due=true" in go.output() and "backup_name=monitoring-backup-acme-2026-12" in go.output()


def test_own_run_and_expired_artifacts_are_left_out(go):
    stored = [(99, "2026-12-28", ["own"]), (3, "2026-12-22", "expired"), (1, "2026-12-14", ["w1"])]
    _, _, db = go(GitHub({NAME: stored}))
    assert answers(db) == ["w1"]


def test_a_short_outage_is_waited_out(go):
    code, _, db = go(GitHub({NAME: [(1, "2026-12-21", ["w1"])]}, broken_tries=2))
    assert code == 0 and answers(db) == ["w1"]


def test_a_database_that_cannot_be_loaded_stops_the_run(go):
    """Never fall back to an older week or an empty start: that is how answers got lost."""
    github = GitHub({NAME: [(2, "2026-12-21", ["w1", "w2"]), (1, "2026-12-14", ["w1"])]}, broken_tries=3)
    code, out, db = go(github)
    assert code == 1 and not db.exists()
    error = next(line for line in out.splitlines() if line.startswith("::error::"))
    assert report_run_failure.classify(error)[0] == "history"


def test_an_unreadable_list_stops_the_run(go):
    def broken(args):
        raise subprocess.CalledProcessError(1, "gh")

    code, out, db = go(broken)
    assert code == 1 and "::error::" in out and not db.exists()


def test_a_damaged_file_is_skipped_with_a_warning(go):
    code, out, db = go(GitHub({NAME: [(2, "2026-12-21", None), (1, "2026-12-14", ["w1"])]}))
    assert code == 0 and answers(db) == ["w1"] and "::warning::" in out


def test_first_run_is_quiet(go):
    code, out, db = go(GitHub({}))
    assert code == 0 and not db.exists() and "starting a new one" in out and "::" not in out


def test_lost_history_warns_and_names_the_backup(go):
    backup = {"monitoring-backup-acme-2026-11": [(4, "2026-11-02", ["w"])]}
    code, out, _ = go(GitHub({NAME: [(1, "2026-09-01", "expired")], **backup}))
    assert code == 0 and "::warning::" in out and "monitoring-backup-acme-2026-11" in out
    assert "history lost" in go.summary()


def test_backup_only_once_a_month(go):
    go(GitHub({NAME: [(1, "2026-12-21", ["w1"])], "monitoring-backup-acme-2026-12": [(5, "2026-12-07", ["w0"])]}))
    assert "backup_due=false" in go.output()


def test_months_before_january():
    seen = []
    today = datetime.date(2027, 1, 4)
    github = GitHub({})
    rr.report_missing("o/r", NAME, [{"name": NAME, "created_at": ""}], today,
                      lambda a: seen.append(a[1]) or github(a), lambda s: None)
    assert "acme-2027-01&" in seen[0] and "acme-2026-12&" in seen[1] and len(seen) == 14


def test_workflow_stores_nothing_without_the_restored_history():
    flow = yaml.safe_load((ROOT / ".github" / "workflows" / "monitoring.yml").read_text(encoding="utf-8"))
    steps = {s["name"]: s for s in flow["jobs"]["monitor"]["steps"] if "name" in s}
    assert "pipefail" in steps["Restore previous results database"]["run"]
    assert "steps.restore.outcome == 'success'" in steps["Upload results"]["if"]
    for name in ("Run monitoring", "Monthly backup"):  # no always(): a failed restore skips them
        assert "always()" not in steps[name]["if"]
    order = [list(steps).index(n) for n in ("Restore previous results database", "Run monitoring", "Upload results")]
    assert order == sorted(order)


def test_only_damaged_databases_stop_the_run(go):
    """An empty start would be stored as the newest database and replace the history."""
    code, out, db = go(GitHub({NAME: [(2, "2026-12-21", None), (1, "2026-12-14", None)]}))
    assert code == 1 and "::error::" in out and "damaged" in out and not db.exists()
