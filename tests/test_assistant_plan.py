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

from monitoring.assistant_plan import clean_engines, clean_plan, engines_for, load_plan  # noqa: E402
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
