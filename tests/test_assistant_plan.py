"""Which assistant answers which question, and how often (monitoring/assistant_plan.py). No API calls."""
from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))
import import_target  # noqa: E402

from monitoring.assistant_plan import clean_engines, clean_plan, engines_for, history_from_rows, load_plan  # noqa: E402
from monitoring.run import estimate_run_cost  # noqa: E402
from monitoring.run_list import load_run_list  # noqa: E402

ALL = ["claude", "gpt", "gemini"]
FIRST_WEEK, LATER = date(2027, 1, 4), date(2027, 1, 11)


def test_without_a_plan_everyone_answers_everything():
    assert engines_for({"id": "q1"}, ALL, {}, LATER) == ALL


def test_monthly_only_in_the_first_check_of_the_month_and_off_never():
    plan = {"claude": "monthly", "gpt": "off"}
    assert engines_for({"id": "q1"}, ALL, plan, FIRST_WEEK) == ["claude", "gemini"]
    assert engines_for({"id": "q1"}, ALL, plan, LATER) == ["gemini"]


def test_a_question_names_its_own_assistants_and_the_plan_still_applies():
    q = {"id": "q1", "engines": ["gemini", "claude"]}
    assert engines_for(q, ALL, {}, LATER) == ["claude", "gemini"]
    assert engines_for(q, ALL, {"claude": "monthly"}, LATER) == ["gemini"]
    assert engines_for(q, ["gpt"], {}, LATER) == []  # its assistants are not enabled


def test_cleaning_drops_unknown_values():
    assert clean_plan({"claude": "monthly", "gpt": "daily", "bard": "weekly"}) == {"claude": "monthly"}
    assert clean_engines(["gemini", "bard"]) == ["gemini"] and clean_engines([]) is None and clean_engines("x") is None


def test_cost_estimate_counts_each_assistant_by_its_own_questions():
    cfgs = {"claude": {"model": "claude-sonnet-5", "max_searches": 1},
            "gemini": {"model": "gemini-3.5-flash-lite", "grounding": True}}
    full, _ = estimate_run_cost(10, ["claude", "gemini"], 1, cfgs)
    fewer, _ = estimate_run_cost({"claude": 2, "gemini": 10}, ["claude", "gemini"], 1, cfgs)
    assert fewer.num_calls == 12 and fewer.total_usd < full.total_usd
    assert fewer.per_engine_usd["gemini"] == full.per_engine_usd["gemini"]


def test_target_json_carries_the_plan_and_each_questions_assistants(tmp_path):
    data = {"format": import_target.FORMAT, "brand": {"name": "Acme"},
            "categories": [{"id": "t1", "label_en": "Toys"}],
            "assistants": {"claude": "monthly", "gpt": "sometimes"},
            "questions": [{"id": "q1", "text": "Which toy?", "categories": ["t1"], "engines": ["gemini", "gpt"]},
                          {"id": "q2", "text": "Best toy shop?", "categories": ["t1"]}]}
    parts = import_target.parse(data)
    assert parts["assistants"] == {"claude": "monthly"}
    assert parts["questions"][0]["engines"] == ["gpt", "gemini"] and "engines" not in parts["questions"][1]
    settings = tmp_path / "settings.json"
    settings.write_text("{}", encoding="utf-8")
    tdir = import_target.write(parts, settings, None, root=tmp_path)
    assert load_plan(tdir) == {"claude": "monthly"}
    run = json.loads((tdir / "run_list.json").read_text(encoding="utf-8"))["questions"]
    assert run[0]["engines"] == ["gpt", "gemini"] and "engines" not in run[1]
    assert load_run_list(tdir)[0]["engines"] == ["gpt", "gemini"]  # what run.py reads
    # Saved again without a plan: the old file goes, so everyone answers weekly again.
    data.pop("assistants")
    import_target.write(import_target.parse(data), settings, None, root=tmp_path)
    assert load_plan(tdir) == {}


# ---- Self-adjusting: settled answers wait (same cases as tests/monitor.test.js) ----
WEEKS = ["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"]


def _row(q, e, day, mentioned, cited=(), variant=0, hour="05"):
    return (q, e, f"{day}T{hour}:00:00Z", mentioned, list(cited), variant)


def _history():
    rows = [_row("q1", "claude", d, 0) for d in WEEKS]
    rows += [_row("q1", "gemini", d, int(i == 3)) for i, d in enumerate(WEEKS)]
    return history_from_rows(rows, "acme.example")["q1"]


def test_four_equal_results_let_an_assistant_wait_and_a_change_keeps_it_weekly():
    assert engines_for({"id": "q1"}, ALL, {}, date(2027, 2, 1), _history()) == ["gpt", "gemini"]


def test_key_questions_never_wait():
    assert engines_for({"id": "q1", "key": True}, ALL, {}, date(2027, 2, 1), _history()) == ALL


def test_after_four_weeks_a_settled_answer_is_asked_again():
    assert engines_for({"id": "q1"}, ALL, {}, date(2027, 2, 22), _history()) == ALL


def test_own_site_linked_is_its_own_result_and_variants_and_older_answers_of_a_day_are_ignored():
    rows = [_row("q2", "gpt", "2027-01-04", 1, ["acme.example"]), _row("q2", "gpt", "2027-01-04", 1, hour="04"),
            _row("q2", "gpt", "2027-01-11", 0, variant=1), _row("q2", "gpt", "2027-01-11", 1, ["shop.acme.example"])]
    h = history_from_rows(rows, "www.acme.example")["q2"]["gpt"]
    assert [(d.isoformat(), o) for d, o in h] == [("2027-01-04", (True, True)), ("2027-01-11", (True, True))]


def test_run_reads_the_history_from_the_results_database(tmp_path):
    import sqlite3

    from monitoring.run import ensure_schema, load_history
    db = tmp_path / "runs.sqlite"
    conn = sqlite3.connect(db)
    ensure_schema(conn)
    for d in WEEKS:
        conn.execute("INSERT INTO runs (question_id, engine, model, run_index, timestamp, mentioned, cited_urls, "
                     "answer_text) VALUES ('q1', 'claude', 'm', 0, ?, 0, '[]', 'x')", (f"{d}T05:00:00Z",))
    conn.commit()
    conn.close()
    (tmp_path / "brand.json").write_text('{"domain": "acme.example"}', encoding="utf-8")
    h = load_history(str(db), tmp_path)
    assert engines_for({"id": "q1"}, ["claude"], {}, date(2027, 2, 1), h["q1"]) == []
    assert load_history(str(tmp_path / "none.sqlite"), tmp_path) == {}


def test_a_settled_answer_that_waited_still_counts_in_the_weekly_trend():
    """Claude said "not named" four weeks running and waited in week five; Gemini named the brand.
    Without carrying Claude's result, week five would read 100 % instead of 50 %."""
    from monitoring.assistant_plan import with_settled
    from scripts.export_monitoring import build_trend
    days = ["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01"]
    rows = [{"question_id": "q1", "engine": "claude", "timestamp": f"{d}T05:00:00", "mentioned": 0,
             "cited_urls": "[]", "variant": 0} for d in days[:4]]
    rows += [{"question_id": "q1", "engine": "gemini", "timestamp": f"{d}T05:00:00", "mentioned": 1,
              "cited_urls": "[]", "variant": 0} for d in days]
    assert build_trend(rows)[-1]["rate"] == 100
    filled = with_settled(rows, "acme.example")
    assert [r for r in filled if r.get("carried")] == [
        {"question_id": "q1", "engine": "claude", "timestamp": "2027-02-01T05:00:00", "mentioned": 0,
         "variant": 0, "cited_urls": "[]", "carried": True}]
    assert build_trend(filled)[-1]["rate"] == 50
    # Not settled (only three answers): nothing is carried.
    assert not [r for r in with_settled(rows[1:], "acme.example") if r.get("carried")]


def test_default_plan_is_claude_monthly_for_consumer_only():
    from monitoring.assistant_plan import default_plan
    assert default_plan("consumer") == {"claude": "monthly"}
    for t in ("startup", "small", "large", None, ""):
        assert default_plan(t) == {}
