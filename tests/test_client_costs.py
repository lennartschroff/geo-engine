"""Tests for scripts/client_costs.py (fictional data, temporary SQLite)."""
import csv
import io
import json
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from monitoring.run_summary import engine_cost  # noqa: E402
from scripts import client_costs as cc  # noqa: E402

ENGINES = {
    "claude": {"enabled": True, "max_searches": 1},
    "gpt": {"enabled": True},
    "gemini": {"enabled": True, "grounding": False, "free_tier": True},
}


def make_db(folder, answers):
    """answers: [(engine, day, how many)]"""
    folder.mkdir(parents=True)
    conn = sqlite3.connect(folder / "runs.sqlite")
    conn.execute("CREATE TABLE runs (question_id TEXT, engine TEXT, timestamp TEXT)")
    for engine, day, n in answers:
        conn.executemany("INSERT INTO runs VALUES (?, ?, ?)",
                         [(f"q{i}", engine, f"{day}T05:10:00+00:00") for i in range(n)])
    conn.commit()
    conn.close()


@pytest.fixture
def root(tmp_path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "monitoring_settings.json").write_text(json.dumps({"engines": ENGINES}))
    make_db(tmp_path / "results" / "monitoring-results-acme", [
        ("claude", "2026-11-23", 10), ("gpt", "2026-11-23", 10), ("gemini", "2026-11-23", 10),
        ("claude", "2026-12-07", 10), ("claude", "2026-12-14", 10), ("gpt", "2026-12-14", 5)])
    make_db(tmp_path / "results" / "monitoring-results-beispiel", [("gpt", "2026-12-07", 4)])
    return tmp_path


def run(root, capsys, *args):
    assert cc.main([*args, "--root", str(root)]) == 0
    return capsys.readouterr()


def test_totals_per_client_and_month(root, capsys):
    rows = list(csv.DictReader(io.StringIO(run(root, capsys, "--csv").out)))
    assert [(r["client"], r["month"]) for r in rows] == [
        ("acme", "2026-11"), ("acme", "2026-12"), ("beispiel", "2026-11"), ("beispiel", "2026-12")]
    december = rows[1]
    assert [december[f"{e}_answers"] for e in ("claude", "gpt", "gemini")] == ["20", "5", "0"]
    total = engine_cost("claude", 20, ENGINES["claude"]) + engine_cost("gpt", 5, ENGINES["gpt"])
    assert december["total_usd_estimate"] == f"{total:.2f}"
    assert december["per_week_usd_estimate"] == f"{total / 2:.2f}"  # two weeks with a check
    assert rows[0]["gemini_answers"] == "10" and rows[0]["gemini_usd_estimate"] == "0.00"  # free tier


def test_month_without_answers_is_zero(root, capsys):
    out = run(root, capsys).out
    zero = "0 answers, $0.00"
    assert f"| beispiel | 2026-11 | {zero} | {zero} | {zero} | $0.00 | $0.00 |" in out
    assert "not a bill" in out


def test_missing_and_broken_databases_are_named(root, capsys):
    (root / "clients").mkdir()
    (root / "clients" / "neu.json").write_text("{}")
    broken = root / "results" / "monitoring-results-kaputt"
    broken.mkdir()
    (broken / "runs.sqlite").write_text("not a database, only some text that is long enough")
    got = run(root, capsys)
    assert "neu: no database" in got.err and "kaputt: can't read" in got.err
    assert "| acme |" in got.out and "neu" not in got.out


def test_nothing_stored_yet(tmp_path, capsys):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "monitoring_settings.json").write_text("{}")
    got = run(tmp_path, capsys)
    assert got.out == "" and "No stored answers" in got.err
    assert "No stored answers" in run(tmp_path, capsys, str(tmp_path / "nowhere")).err


def test_repository_without_clients(root, capsys):
    make_db(root / "monitoring", [("claude", "2026-12-07", 1)])
    assert "| default | 2026-12 |" in run(root, capsys, str(root / "monitoring")).out
