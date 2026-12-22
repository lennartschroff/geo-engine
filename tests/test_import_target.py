"""Tests for scripts/import_target.py (setup file from the app -> monitoring target)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from monitoring.run_list import load_run_list  # noqa: E402
from scripts import import_target as it  # noqa: E402

SAMPLE = {
    "format": "geo-engine-target/1",
    "brand": {"name": "Müller & Söhne GmbH", "domain": "www.mueller.de", "aliases": ["Müller & Söhne", "Mueller"]},
    "categories": [{"id": "t1", "label_en": "Roofs", "label_de": "Dächer"}],
    "competitors": ["Schmidt Bau", "Schmidt Bau", " ", "Alpha"],
    "questions": [
        {"id": "q1", "text": "Wer deckt Dächer in Ulm?", "categories": ["t1", "gone"]},
        {"id": "q2", "text": "Was kostet ein Dach?", "categories": [], "key": False},
    ],
    "run_list": ["q2", "missing"],
}


def test_company_type_and_about_brand_are_carried():
    data = json.loads(json.dumps(SAMPLE))
    data["brand"]["company_type"] = "startup"
    data["questions"][0]["about_brand"] = True
    p = it.parse(data)
    assert p["brand"]["company_type"] == "startup"
    assert p["questions"][0]["about_brand"] is True
    assert "about_brand" not in p["questions"][1]


def test_unknown_company_type_is_dropped():
    data = json.loads(json.dumps(SAMPLE))
    data["brand"]["company_type"] = "giant"
    assert "company_type" not in it.parse(data)["brand"]


def test_slug_is_ascii_and_short():
    assert it.slug("Müller & Söhne GmbH") == "muller-sohne-gmbh"
    assert it.slug("!!!") == "brand"


def test_parse_cleans_the_file():
    p = it.parse(SAMPLE)
    assert p["brand"]["domain"] == "mueller.de"
    assert p["competitors"] == ["Alpha", "Schmidt Bau"]
    assert p["questions"][0]["categories"] == ["t1"]
    assert p["questions"][1]["key"] is False
    assert p["run_ids"] == ["q2"]


def test_run_list_falls_back_to_key_questions():
    p = it.parse(dict(SAMPLE, run_list=[]))
    assert p["run_ids"] == ["q1"]


@pytest.mark.parametrize("bad, msg", [
    ({}, "format"),
    (dict(SAMPLE, brand={}), "brand.name"),
    (dict(SAMPLE, questions=[]), "no questions"),
    (dict(SAMPLE, questions=[{"id": "q1", "text": "a"}, {"id": "q1", "text": "b"}]), "twice"),
])
def test_parse_rejects_unusable_files(bad, msg):
    with pytest.raises(ValueError, match=msg):
        it.parse(bad)


def test_write_creates_a_target_the_run_reads(tmp_path):
    settings = tmp_path / "settings.json"
    settings.write_text(json.dumps({"target": "targets/geo-engine", "github_repo": "a/b"}), encoding="utf-8")
    tdir = it.write(it.parse(SAMPLE), settings, "someone/fork", root=tmp_path)
    assert tdir == tmp_path / "targets" / "muller-sohne-gmbh"
    s = json.loads(settings.read_text(encoding="utf-8"))
    assert s == {"target": "targets/muller-sohne-gmbh", "github_repo": "someone/fork"}
    assert json.loads((tdir / "competitors.json").read_text(encoding="utf-8"))["names"] == ["Alpha", "Schmidt Bau"]
    assert [q["id"] for q in load_run_list(tdir)] == ["q2"]
    for name in ("brand.json", "categories.json", "questions.json"):
        assert (tdir / name).exists()


def test_main_reports_a_broken_file(tmp_path, capsys):
    f = tmp_path / "target.json"
    f.write_text("{", encoding="utf-8")
    assert it.main([str(f)]) == 1
    assert "Can't use" in capsys.readouterr().err


def test_product_page_and_competitors_come_along():
    data = dict(SAMPLE, categories=[{"id": "t1", "label_en": "Roofs", "page": "https://mueller.de/dach",
                                     "competitors": ["Dachprofi"], "keywords": []}])
    p = it.parse(data)
    assert p["categories"][0]["page"] == "https://mueller.de/dach"
    assert p["categories"][0]["keywords"] == ["roofs"]
    assert "Dachprofi" in p["competitors"]


def test_website_is_carried_and_cleaned():
    data = json.loads(json.dumps(SAMPLE))
    data["brand"]["website"] = "mueller.de/start"
    assert it.parse(data)["brand"]["website"] == "https://mueller.de"
    data["brand"]["website"] = "javascript:alert(1)"
    assert "website" not in it.parse(data)["brand"]
    assert "website" not in it.parse(json.loads(json.dumps(SAMPLE)))["brand"]


def test_logo_is_carried_only_as_an_image_data_url():
    good = dict(SAMPLE, brand=dict(SAMPLE["brand"], logo="data:image/png;base64,iVBORw=="))
    assert it.parse(good)["brand"]["logo"] == "data:image/png;base64,iVBORw=="
    for bad in ("https://contoso.example/logo.png", "data:text/html;base64,PGI+", 5):
        assert "logo" not in it.parse(dict(SAMPLE, brand=dict(SAMPLE["brand"], logo=bad)))["brand"]


def test_proof_groups_and_start_are_carried(tmp_path):
    data = json.loads(json.dumps(SAMPLE))
    data["questions"][0]["group"] = "work"
    data["questions"][1]["group"] = "maybe"
    data["proof"] = {"start": "2027-01-04"}
    p = it.parse(data)
    assert p["questions"][0]["group"] == "work"
    assert "group" not in p["questions"][1]
    assert p["proof"] == {"start": "2027-01-04"}
    settings = tmp_path / "settings.json"
    settings.write_text("{}", encoding="utf-8")
    tdir = it.write(p, settings, None, root=tmp_path)
    assert json.loads((tdir / "proof.json").read_text(encoding="utf-8"))["start"] == "2027-01-04"


def test_a_bad_proof_start_is_dropped():
    data = json.loads(json.dumps(SAMPLE))
    data["proof"] = {"start": "next monday"}
    assert "proof" not in it.parse(data)


def test_season_is_carried_into_questions_and_run_list(tmp_path):
    data = json.loads(json.dumps(SAMPLE))
    data["questions"][1]["season"] = {"occasion": "christmas", "from": "10-15", "to": "12-24"}
    data["questions"][0]["season"] = {"occasion": "Not Valid"}
    p = it.parse(data)
    assert p["questions"][1]["season"] == {"occasion": "christmas", "from": "10-15", "to": "12-24"}
    assert "season" not in p["questions"][0]
    settings = tmp_path / "s.json"
    settings.write_text("{}")
    tdir = it.write(p, settings, None, root=tmp_path)
    assert load_run_list(tdir)[0]["season"]["occasion"] == "christmas"


def _consumer(**extra):
    data = json.loads(json.dumps(SAMPLE))
    data["brand"]["company_type"] = "consumer"
    data.update(extra)
    return data


def test_consumer_without_a_plan_asks_claude_once_a_month():
    assert it.parse(_consumer())["assistants"] == {"claude": "monthly"}


def test_consumer_keeps_its_own_plan_or_an_explicit_empty_one():
    own = {"gemini": "weekly", "claude": "off"}
    assert it.parse(_consumer(assistants=own))["assistants"] == own
    assert "assistants" not in it.parse(_consumer(assistants={}))  # chosen: everyone weekly


def test_other_company_types_get_no_default_plan():
    for t in ("startup", "small", "large", None):
        data = json.loads(json.dumps(SAMPLE))
        if t:
            data["brand"]["company_type"] = t
        assert "assistants" not in it.parse(data)
