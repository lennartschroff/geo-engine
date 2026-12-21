"""Tests for monitoring/run_summary.py (fictional data, temporary SQLite)."""
import json
import sqlite3
import sys
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from monitoring import run_summary as rs  # noqa: E402

SETTINGS = {
    "engines": {
        "claude": {"enabled": True, "model": "claude-sonnet-5", "max_searches": 1},
        "gpt": {"enabled": True, "model": "gpt-6.2-sol"},
        "gemini": {"enabled": True, "model": "g", "grounding": False, "free_tier": True},
    },
    "budget": {"max_usd_per_run": 2.5},
}


def make_db(path, rows):
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE runs (question_id TEXT, engine TEXT, model TEXT, run_index INTEGER, "
                 "timestamp TEXT, mentioned INTEGER, cited_urls TEXT, answer_text TEXT)")
    for engine, ts, cited in rows:
        conn.execute(
            "INSERT INTO runs VALUES ('q1', ?, ?, 0, ?, 1, ?, '')", (engine, f"{engine}-model", ts, json.dumps(cited)),
        )
    conn.commit()
    conn.close()


def settings_file(tmp_path, data=SETTINGS):
    p = tmp_path / "settings.json"
    p.write_text(json.dumps(data), encoding="utf-8")
    return p


def test_all_assistants_present(tmp_path):
    db = tmp_path / "r.sqlite"
    make_db(db, [("claude", "2026-12-07T05:10:00+00:00", ["https://a.example"]),
                 ("gpt", "2026-12-07T05:11:00+00:00", []),
                 ("gemini", "2026-12-07T05:12:00+00:00", ["https://b.example"])])
    md = rs.build(db, settings_file(tmp_path), client="acme")
    assert "Monitoring run: acme" in md
    assert "| Claude | 1 | 1 | claude-model | $0.05 |" in md
    assert "| ChatGPT | 1 | 0 |" in md
    assert "| Gemini | 1 | 1 | gemini-model | $0.00 |" in md
    assert "Missing" not in md
    assert "$2.50 cap" in md


def test_missing_assistant_and_only_latest_run(tmp_path):
    db = tmp_path / "r.sqlite"
    make_db(db, [("gpt", "2026-11-30T05:00:00+00:00", []),  # earlier run, must not count
                 ("claude", "2026-12-07T05:10:00+00:00", ["https://a.example"]),
                 ("gemini", "2026-12-07T05:12:00+00:00", [])])
    md = rs.build(db, settings_file(tmp_path))
    assert "**Missing: ChatGPT**" in md
    assert "| ChatGPT | 0 | 0 |" in md
    assert "Missing: Claude" not in md


def test_disabled_assistant_is_not_missing(tmp_path):
    db = tmp_path / "r.sqlite"
    make_db(db, [("claude", "2026-12-07T05:10:00+00:00", [])])
    data = json.loads(json.dumps(SETTINGS))
    data["engines"]["gpt"]["enabled"] = False
    data["engines"]["gemini"]["enabled"] = False
    assert "Missing" not in rs.build(db, settings_file(tmp_path, data))


def test_empty_or_absent_database_prints_note(tmp_path):
    db = tmp_path / "r.sqlite"
    make_db(db, [])
    assert "No run found" in rs.build(db, settings_file(tmp_path))
    assert "No run found" in rs.build(tmp_path / "none.sqlite", settings_file(tmp_path))


def test_old_rows_count_as_no_run(tmp_path):
    db = tmp_path / "r.sqlite"
    make_db(db, [("claude", "2026-12-01T05:10:00+00:00", [])])
    now = datetime(2026, 12, 7, 6, 0, tzinfo=UTC)
    assert "No run found" in rs.build(db, settings_file(tmp_path), max_age_hours=3, now=now)


def test_main_exits_zero_even_when_broken(tmp_path, capsys):
    bad = tmp_path / "bad.sqlite"
    bad.write_text("not a database")
    assert rs.main(["--db", str(bad), "--settings", str(settings_file(tmp_path))]) == 0
    assert "No summary" in capsys.readouterr().out
    assert rs.main(["--db", str(tmp_path / "x"), "--settings", str(tmp_path / "missing.json")]) == 0


def test_names_missing_from_the_competitor_list_are_suggested(tmp_path):
    """Fictional answers: Ohrlaf has a cited site, ToysReloved a capital inside; "Puzzles" is just a word."""
    import shutil

    import pytest
    if not shutil.which("node"):
        pytest.skip("node not installed")
    target = tmp_path / "target"
    target.mkdir()
    (target / "brand.json").write_text(json.dumps({"name": "Acme", "aliases": ["Acme"]}), encoding="utf-8")
    (target / "competitors.json").write_text(json.dumps({"names": ["Fabrikam"]}), encoding="utf-8")
    db = tmp_path / "runs.sqlite"
    conn = sqlite3.connect(db)
    conn.execute("CREATE TABLE runs (question_id TEXT, engine TEXT, model TEXT, run_index INTEGER, "
                 "timestamp TEXT, mentioned INTEGER, cited_urls TEXT, answer_text TEXT)")
    ts = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S")
    for q, engine, cited, text in [
            ("q1", "gemini", ["ohrlaf.de"], "Try *ToysReloved*, **Ohrlaf** or *Puzzles*. Fabrikam too."),
            ("q2", "gpt", [], "**Ohrlaf** and *ToysReloved*; *Puzzles* help.")]:
        conn.execute("INSERT INTO runs VALUES (?, ?, 'm', 0, ?, 0, ?, ?)", (q, engine, ts, json.dumps(cited), text))
    conn.commit()
    conn.close()
    out = rs.build(db, settings_file(tmp_path, dict(SETTINGS, target=str(target))))
    assert "not on your competitor list:** Ohrlaf (2 answers), ToysReloved (2 answers)" in out
    assert "Puzzles" not in out and "Fabrikam (" not in out
