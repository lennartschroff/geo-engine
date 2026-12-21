"""Tests for scripts/suggest_questions.py: fake engine and crawl, no paid call."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import suggest_questions as sq  # noqa: E402


@pytest.fixture
def target(tmp_path):
    t = tmp_path / "bunte-bahn"
    t.mkdir()
    brand = {"name": "Bunte Bahn", "short": "Bunte Bahn", "domain": "bunte-bahn.example",
             "aliases": ["Bunte Bahn"], "website": "https://bunte-bahn.example"}
    cat = {"id": "wood", "label_en": "Wooden toys", "label_de": "Holzspielzeug", "keywords": ["wooden toys"]}
    (t / "brand.json").write_text(json.dumps(brand))
    (t / "categories.json").write_text(json.dumps([cat]))
    (t / "competitors.json").write_text(json.dumps({"names": ["Spielwelt Muster"]}))
    return t


def boom(*a, **k):
    raise AssertionError("must not be called")


def test_dry_run_makes_no_call_and_no_crawl(target, capsys):
    assert sq.main(["--target", str(target), "--dry-run"], engine_call=boom, crawl=boom) == 0
    out = capsys.readouterr().out
    assert "Estimated cost" in out and "no crawl and no call" in out
    assert "at least one question per stage" in out and "Spielwelt Muster" in out
    assert not (target / "questions.json").exists()


def test_declined_cost_makes_no_call(target, monkeypatch, capsys):
    monkeypatch.setenv("GEMINI_API_KEY", "x")
    monkeypatch.setattr("builtins.input", lambda _: "n")
    assert sq.main(["--target", str(target)], engine_call=boom, crawl=lambda b: []) == 0
    assert "nothing was called" in capsys.readouterr().out


def test_no_key_no_call(target, monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert sq.main(["--target", str(target), "--yes"], engine_call=boom, crawl=lambda b: []) == 1


def test_one_call_site_text_in_prompt_and_weak_questions_left_out(target, monkeypatch, capsys):
    monkeypatch.setenv("GEMINI_API_KEY", "x")
    seen = []

    def fake(prompt, engine):
        seen.append((prompt, engine))
        return json.dumps({"questions": [
            {"text": "Which wooden toys suit a three-year-old who loves trains?", "topic": "Wooden toys",
             "stage": "discover"},
            {"text": "Is Bunte Bahn a good brand for wooden trains?", "topic": "Wooden toys", "stage": "decide"},
            {"text": "Best toys?", "topic": "Wooden toys", "stage": "compare"},
        ]})

    pages = [{"url": "https://bunte-bahn.example/", "title": "Wooden trains", "h1": ["Play with wood"], "h2": [],
              "text": "Beech wood tracks."}]
    assert sq.main(["--target", str(target), "--yes"], engine_call=fake, crawl=lambda b: pages) == 0
    assert len(seen) == 1 and seen[0][1] == "gemini"
    assert "Wooden trains: Play with wood: Beech wood tracks." in seen[0][0]
    qs = json.loads((target / "questions.json").read_text())
    assert [q["text"] for q in qs] == ["Which wooden toys suit a three-year-old who loves trains?"]
    assert qs[0]["categories"] == ["wood"] and qs[0]["id"] == "q1"
    out = capsys.readouterr().out
    assert "Left out (brand)" in out and "Left out (short)" in out


def test_engine_choice_prefers_the_cheaper_key():
    assert sq.pick_engine({"GEMINI_API_KEY": "a", "ANTHROPIC_API_KEY": "b"}) == "gemini"
    assert sq.pick_engine({"ANTHROPIC_API_KEY": "b"}) == "claude"
    assert sq.pick_engine({}) is None


def test_site_digest_is_capped():
    pages = [{"title": f"Page {i}", "text": "x" * 190} for i in range(50)]
    assert len(sq.site_digest(pages)) <= 2000


def test_prompt_and_app_share_the_rules():
    js = (ROOT / "app" / "monitor.js").read_text(encoding="utf-8")
    py = sq.questions_prompt({"name": "A", "offer": "b"}, {"id": "p1", "name": "X", "lang": "en"}, [], [], "site",
                             [{"id": "x", "label": "X"}])
    for phrase in ("at least one question per stage", "The buyer is not always the user: parents buy for children",
                   "recommendation of providers or products", "5 to 25 words", "What its website says",
                   "Seasonal occasions: add 2 to 4 questions"):
        assert phrase in js and phrase in py


def _with_type(target, company_type):
    brand = json.loads((target / "brand.json").read_text())
    brand["company_type"] = company_type
    (target / "brand.json").write_text(json.dumps(brand))


def test_occasions_fit_the_company_type():
    occ = sq.load_occasions()
    consumer = {o["id"] for o in sq.occasions_for(occ, "consumer")}
    business = {o["id"] for o in sq.occasions_for(occ, "small")}
    assert "christmas" in consumer and "budget_planning" not in consumer
    assert "budget_planning" in business and "christmas" not in business
    assert sq.occasions_for(occ, "consumer", "de")[0]["label"] == "Weihnachten"


def test_dry_run_prompt_lists_the_occasions_that_fit(target, capsys):
    _with_type(target, "consumer")
    assert sq.main(["--target", str(target), "--dry-run"], engine_call=boom, crawl=boom) == 0
    out = capsys.readouterr().out
    assert "- christmas: Christmas" in out and "budget_planning" not in out


def test_seasonal_questions_are_saved_with_their_season(target, monkeypatch):
    _with_type(target, "consumer")
    monkeypatch.setenv("GEMINI_API_KEY", "x")

    def fake(prompt, engine):
        return json.dumps({"questions": [
            {"text": "Which wooden toys make a good Christmas gift for a four-year-old?", "topic": "Wooden toys",
             "stage": "discover", "season": "christmas"},
            {"text": "Which wooden toys make a good gift for a toddler that lasts?", "topic": "Wooden toys",
             "stage": "decide", "season": "made_up"},
        ]})

    assert sq.main(["--target", str(target), "--yes"], engine_call=fake, crawl=lambda b: []) == 0
    qs = json.loads((target / "questions.json").read_text())
    assert qs[0]["season"] == {"occasion": "christmas"}
    assert "season" not in qs[1]  # an unknown occasion is dropped: asked all year
