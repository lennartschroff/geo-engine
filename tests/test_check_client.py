"""Tests for scripts/check_client.py (offline check of a client file)."""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts import check_client as cc  # noqa: E402
from scripts import import_target as it  # noqa: E402

GOOD = {
    "format": "geo-engine-target/1",
    "brand": {"name": "Mueller Bau", "domain": "mueller.de", "aliases": ["Mueller Bau", "Müller Bau"]},
    "categories": [{"id": "t1", "label_en": "Roofs"}],
    "competitors": ["Schmidt Bau"],
    "questions": [
        {"id": "q1", "text": "Wer deckt Dächer in Ulm?"},
        {"id": "q2", "text": "Was kostet ein neues Dach?"},
        {"id": "q3", "text": "Welche Firma baut Carports?"},
        {"id": "q4", "text": "Which roofer in Ulm is reliable?"},
        {"id": "q5", "text": "Best company for solar panels near Stuttgart"},
    ],
}


def run(tmp_path, data, capsys, name="c.json"):
    f = tmp_path / name
    f.write_text(json.dumps(data), encoding="utf-8")
    code = cc.main([str(f)])
    return code, capsys.readouterr().out


def variant(**changes):
    d = copy.deepcopy(GOOD)
    for k, v in changes.items():
        if k in ("name", "domain", "aliases"):
            d["brand"][k] = v
        else:
            d[k] = v
    return d


def test_valid_file_exits_0_with_cost_and_secrets(tmp_path, capsys):
    code, out = run(tmp_path, GOOD, capsys)
    assert code == 0
    assert "WARNING" not in out
    assert "Expected cost per weekly run: about $" in out
    assert "ANTHROPIC_API_KEY" in out and "OPENAI_API_KEY" in out and "GEMINI_API_KEY" in out


def test_all_hard_errors_listed_at_once(tmp_path, capsys):
    bad = variant(name="", questions=[{"id": "a", "text": "x"}, {"id": "a", "text": ""}, "nope", {"text": "y"}])
    code, out = run(tmp_path, bad, capsys)
    assert code == 1
    for part in ("brand.name is missing", "appears twice", "questions[1].text is missing",
                 "questions[2] is not an object", "questions[3].id is missing"):
        assert part in out
    assert out.count("ERROR:") >= 5


def test_wrong_format_and_no_questions_and_unreadable(tmp_path, capsys):
    assert cc.hard_errors({"format": "x"})
    assert "no questions" in cc.hard_errors(variant(questions=[]))
    f = tmp_path / "broken.json"
    f.write_text("{", encoding="utf-8")
    assert cc.main([str(f)]) == 1
    assert "can't read" in capsys.readouterr().out


def test_hard_errors_match_parse(tmp_path):
    assert cc.hard_errors(GOOD) == []
    it.parse(GOOD)


def warn(data):
    return cc.warnings(it.parse(data))


def test_warning_no_aliases():
    assert any("No brand aliases" in w for w in warn(variant(aliases=[])))


def test_warning_no_domain():
    assert any("No website domain" in w for w in warn(variant(domain="")))


def test_warning_few_questions():
    d = variant(questions=GOOD["questions"][:3])
    assert any("fewer than 5" in w for w in warn(d))


def test_warning_brand_in_question_but_not_about_brand():
    qs = copy.deepcopy(GOOD["questions"])
    qs[0]["text"] = "Is Mueller Bau any good?"
    assert any("q1" in w and "brand name" in w for w in warn(variant(questions=qs)))
    qs[0]["about_brand"] = True
    assert not any("brand name" in w for w in warn(variant(questions=qs)))


def test_warning_duplicate_and_near_duplicate():
    qs = copy.deepcopy(GOOD["questions"])
    qs[1]["text"] = qs[0]["text"].upper()
    qs[3]["text"] = "Which roofer in Ulm is reliable"
    qs.append({"id": "q6", "text": "Which roofer in Ulm is reliable!"})
    w = warn(variant(questions=qs))
    assert any("q1 and q2 have the same text" in x for x in w)
    assert any("q4 and q6" in x for x in w)


def test_warning_no_competitors():
    assert any("No competitors" in w for w in warn(variant(competitors=[])))


def test_warning_no_question_in_main_language():
    qs = [{"id": f"q{i}", "text": t} for i, t in enumerate(
        ["Which roofer is reliable?", "What does a new roof cost?", "Best carport builder",
         "Who installs solar panels?", "How long does a roof last?"])]
    assert any("No question in German" in w for w in warn(variant(questions=qs)))
    assert not any("main language" in w for w in warn(variant(questions=qs, domain="mueller.com")))


def test_no_secrets_when_no_engine_enabled():
    settings = {"engines": {e: {"enabled": False} for e in ("claude", "gpt", "gemini")}}
    usd, calls, engines, secrets, notes = cc.cost_and_secrets(it.parse(GOOD), settings)
    assert (usd, calls, engines, secrets) == (0.0, 0, [], []) and notes


def test_default_files_prefers_clients(tmp_path):
    (tmp_path / "target.json").write_text("{}")
    assert cc.default_files(tmp_path) == [tmp_path / "target.json"]
    (tmp_path / "clients").mkdir()
    (tmp_path / "clients" / "a.json").write_text("{}")
    assert cc.default_files(tmp_path) == [tmp_path / "clients" / "a.json"]


def test_real_target_converted_passes():
    """The repo's own target (targets/geo-engine) as a setup file has no hard errors."""
    t = Path(__file__).resolve().parent.parent / "targets" / "geo-engine"
    data = {"format": it.FORMAT, "brand": json.loads((t / "brand.json").read_text(encoding="utf-8")),
            "categories": json.loads((t / "categories.json").read_text(encoding="utf-8")),
            "competitors": json.loads((t / "competitors.json").read_text(encoding="utf-8")).get("names", []),
            "questions": json.loads((t / "questions.json").read_text(encoding="utf-8"))}
    assert cc.hard_errors(data) == []
