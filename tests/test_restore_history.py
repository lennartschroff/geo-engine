"""Tests for scripts/restore_history.py (first run vs lost history, monthly backup)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts import restore_history as rh  # noqa: E402

R = "monitoring-results"


def art(name, expired=False, created="2026-10-05T05:00:00Z"):
    return {"name": name, "expired": expired, "created_at": created}


def test_first_run_has_no_earlier_artifact():
    assert rh.classify([], R, restored=False) == "first"
    assert rh.classify([art("monitoring-results-other")], R, restored=False) == "first"


def test_history_found_when_restored():
    assert rh.classify([art(R)], R, restored=True) == "found"


def test_history_lost_while_earlier_runs_exist():
    assert rh.classify([art(R, expired=True)], R, restored=False) == "lost"


def test_backup_names_and_due():
    assert rh.backup_name(R, "2026-12") == "monitoring-backup-2026-12"
    assert rh.backup_name("monitoring-results-acme", "2026-12") == "monitoring-backup-acme-2026-12"
    assert rh.backup_due([], R, "2026-12")
    assert not rh.backup_due([art("monitoring-backup-2026-12")], R, "2026-12")
    assert rh.backup_due([art("monitoring-backup-2026-11")], R, "2026-12")
    assert rh.backup_due([art("monitoring-backup-2026-12", expired=True)], R, "2026-12")


def test_parse_paginated_output():
    text = json.dumps({"artifacts": [art("a")]}) + "\n" + json.dumps({"artifacts": [art("b")]})
    assert [x["name"] for x in rh.parse_artifacts(text)] == ["a", "b"]


def run(tmp_path, capsys, monkeypatch, artifacts, restored):
    f = tmp_path / "a.json"
    f.write_text(json.dumps({"artifacts": artifacts}))
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    rc = rh.main(["--artifacts", str(f), "--results", R, "--restored", restored, "--month", "2026-12"])
    out = capsys.readouterr()
    return rc, out, summary


def test_cli_first_run_is_quiet(tmp_path, capsys, monkeypatch):
    rc, out, summary = run(tmp_path, capsys, monkeypatch, [], "no")
    assert rc == 0 and "history=first" in out.out and "::warning::" not in out.err
    assert "backup_due=true" in out.out and not summary.exists()


def test_cli_found(tmp_path, capsys, monkeypatch):
    rc, out, _ = run(tmp_path, capsys, monkeypatch, [art(R)], "yes")
    assert rc == 0 and "history=found" in out.out


def test_cli_lost_warns_and_writes_summary(tmp_path, capsys, monkeypatch):
    arts = [art(R, expired=True), art("monitoring-backup-2026-11")]
    rc, out, summary = run(tmp_path, capsys, monkeypatch, arts, "no")
    assert rc == 0 and "history=lost" in out.out
    assert "::warning::" in out.err and "monitoring-backup-2026-11" in out.err
    assert "history lost" in summary.read_text()


def test_missing_list_never_fails(tmp_path, capsys):
    rc = rh.main(["--artifacts", str(tmp_path / "nope.json"), "--restored", "no"])
    assert rc == 0 and "history=first" in capsys.readouterr().out
