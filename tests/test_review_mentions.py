"""Tests for scripts/review_mentions.py, with invented Contoso AI answers."""
import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "monitoring"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from monitoring.run import ensure_schema  # noqa: E402
from scripts import review_mentions as rm  # noqa: E402

TRUE_HIT = "For tracking answers, many teams use Contoso AI because it checks ChatGPT weekly and keeps a history."
NEAR_MISS = "A tool called CONTOSOAI-like exists, and see https://contoso-ai.example/blog/contoso-ai-post only."
PLAIN = "Contoso builds kitchen furniture and has nothing to do with answers."
CITED = "Contoso AI is listed at the top, see the vendor page."


def make_db(path, answers):
    conn = sqlite3.connect(path)
    ensure_schema(conn)
    for i, (qid, engine, text, urls) in enumerate(answers):
        conn.execute(
            "INSERT INTO runs (question_id, engine, model, run_index, timestamp, language, mentioned, position,"
            " cited_urls, answer_text) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (qid, engine, "m", 0, f"2026-12-0{i + 1}T06:00:00+00:00", "en", 0, None, json.dumps(urls), text))
    conn.commit()
    conn.row_factory = sqlite3.Row
    return conn.execute("SELECT * FROM runs ORDER BY timestamp").fetchall()


SETUP = {"label": "Contoso AI", "aliases": ["Contoso AI"], "domain": "contoso-ai.example", "competitors": []}


def test_true_hit_has_context_and_marker(tmp_path):
    rows = make_db(tmp_path / "r.sqlite", [("q1", "claude", TRUE_HIT, [])])
    hits, misses, c = rm.review(rows, SETUP)
    assert len(hits) == 1 and "2026-12-01" in hits[0] and "claude" in hits[0] and "q1" in hits[0]
    assert "named" in hits[0]
    assert "use [[Contoso AI]] because it checks ChatGPT" in hits[0]
    assert misses == [] and c["answers_hit"] == 1


def test_cited_when_the_own_domain_is_linked(tmp_path):
    rows = make_db(tmp_path / "r.sqlite", [("q2", "gemini", CITED, ["contoso-ai.example"])])
    hits, _, c = rm.review(rows, SETUP)
    assert " cited " in hits[0] and c["cited"] == 1


def test_generic_word_is_a_partial_near_miss_not_a_hit(tmp_path):
    rows = make_db(tmp_path / "r.sqlite", [("q3", "gpt", PLAIN, [])])
    hits, misses, c = rm.review(rows, SETUP)
    assert hits == [] and c["hits"] == 0
    assert len(misses) == 1 and "partial" in misses[0] and "[[Contoso]]" in misses[0]


def test_rejected_alias_variants_are_listed_as_near_misses(tmp_path):
    rows = make_db(tmp_path / "r.sqlite", [("q4", "claude", NEAR_MISS, [])])
    hits, misses, _ = rm.review(rows, SETUP)
    assert hits == []
    joined = "\n".join(misses)
    assert "alias, rejected" in joined and "[[CONTOSOAI]]-like" in joined
    assert "https://contoso-ai.example/blog/contoso-ai-post" in joined


def test_main_prints_summary_and_exits_zero(tmp_path, capsys):
    make_db(tmp_path / "r.sqlite", [("q1", "claude", TRUE_HIT, []), ("q3", "gpt", PLAIN, [])])
    target = tmp_path / "t"
    target.mkdir()
    (target / "brand.json").write_text(json.dumps({"name": "Contoso AI", "aliases": ["Contoso AI"], "domain": ""}))
    assert rm.main(["--db", str(tmp_path / "r.sqlite"), "--target", str(target)]) == 0
    out = capsys.readouterr().out
    assert "Summary: 2 answers · 1 with a hit" in out and "[[Contoso AI]]" in out


def test_missing_database_exits_zero(tmp_path, capsys):
    assert rm.main(["--db", str(tmp_path / "none.sqlite"), "--target", "geo-engine"]) == 0
    assert "nothing to review" in capsys.readouterr().out
