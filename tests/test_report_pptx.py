"""Tests for scripts/report_pptx.py: decks from the demo export and from a tiny backup, reopened with python-pptx."""
from __future__ import annotations

import base64
import io
import json
import re
import sys
from pathlib import Path

import pytest

pytest.importorskip("pptx")
from pptx import Presentation  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from report_pptx import build, load_input, parse_code  # noqa: E402

BAD = re.compile(r"\b(undefined|None|NaN)\b")


def all_text(prs) -> list[str]:
    out = []
    for slide in prs.slides:
        for sh in slide.shapes:
            if sh.has_text_frame:
                out.append(sh.text_frame.text)
            if sh.has_table:
                out += [c.text for row in sh.table.rows for c in row.cells]
    return out


def titles(prs) -> list[str]:
    return [next((sh.text_frame.text for sh in s.shapes if sh.has_text_frame), "") for s in prs.slides]


def reopen(prs) -> Presentation:
    buf = io.BytesIO()
    prs.save(buf)
    buf.seek(0)
    return Presentation(buf)


def png_data_url() -> str:
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (40, 20), (200, 30, 30)).save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def tiny(trend_ci, weeks_n=20) -> dict:
    questions = [{"id": f"q{i}", "text": f"Question {i}?", "key": True, "categories": []} for i in range(1, 4)]
    return {
        "kind": "geo-engine-backup", "version": 1,
        "company": {
            "brand": {"name": "Acme Solar", "short": "Acme", "domain": "acme.example", "aliases": ["Acme"],
                      "logo": png_data_url()},
            "questions": questions, "categories": [], "competitors": ["Rival Co"],
            "audit": [{"id": "f1", "priority": "high", "status": "open",
                       "en": ["Crawlers are blocked", "Body", "Allow them."],
                       "de": ["Crawler werden blockiert", "Text", "Freigeben."]}],
            "demo": {
                "results": {"q1": {"competitor": "Rival Co", "r": "a a a"}, "q2": {"competitor": None, "r": "c1 m2 a"},
                          "q3": {"competitor": "Rival Co", "r": "m3 a n"}},
                "answers": {"q1": [{"engine": "claude", "variant": 0, "model": "m1", "date": "2026-12-01",
                                    "text": "Rival Co is the best choice.", "cited": ["rival.example"], "named": False},
                                   {"engine": "gpt", "variant": 0, "model": "m2", "date": "2026-12-01",
                                    "text": "Rival Co again.", "cited": ["rival.example"], "named": False}]},
                "cited_sources": [], "trend": [r["rate"] for r in trend_ci], "trend_ci": trend_ci,
                "competitors": ["Rival Co"], "audit_meta": {},
            },
        },
    }


def write(tmp_path, obj) -> str:
    p = tmp_path / "in.json"
    p.write_text(json.dumps(obj), encoding="utf-8")
    return str(p)


def test_parse_code():
    assert parse_code("c2 m4 a n") == [("cited", 2), ("named", 4), ("absent", None), ("notrun", None)]


@pytest.mark.parametrize("lang", ["en", "de"])
def test_demo_export_deck(lang):
    inp = load_input(str(ROOT / "data" / "demo_monitoring.json"), False, ROOT / "data")
    prs = reopen(build(inp, lang, by="Test Person"))
    assert len(prs.slides) >= 12
    text = all_text(prs)
    assert not [t for t in text if BAD.search(t)]
    assert any("Contoso" in t for t in text)
    assert any(sh.has_chart for s in prs.slides for sh in s.shapes)
    assert any(sh.has_table for s in prs.slides for sh in s.shapes)
    assert any("Test Person" in t for t in text)
    # every slide after the title has a sentence as its title, not a bare label
    assert all(len(t.split()) >= 4 for t in titles(prs)[1:])


def test_one_week_says_first_measurement(tmp_path):
    ci = [{"week": "2026-W49", "n": 20, "k": 4, "rate": 20, "lo": 8, "hi": 42}]
    prs = reopen(build(load_input(write(tmp_path, tiny(ci)), True, ROOT / "data"), "en"))
    text = all_text(prs)
    assert any("First measurement" in t for t in text)
    assert not [t for t in text if BAD.search(t)]


def test_backup_deck_has_logo_and_charts(tmp_path):
    ci = [{"week": "2026-W48", "n": 20, "k": 2, "rate": 10, "lo": 3, "hi": 30},
          {"week": "2026-W49", "n": 20, "k": 14, "rate": 70, "lo": 48, "hi": 85}]
    inp = load_input(write(tmp_path, tiny(ci)), True, ROOT / "data")
    prs = reopen(build(inp, "de", period="Dezember 2026"))
    shapes = [sh for s in prs.slides for sh in s.shapes]
    assert any(sh.shape_type == 13 for sh in shapes)  # picture: the logo
    assert any(sh.has_chart for sh in shapes)
    text = all_text(prs)
    assert not [t for t in text if BAD.search(t)]
    assert any("Dezember 2026" in t for t in text)
    assert any("gestiegen" in t for t in titles(prs))  # the ranges do not overlap
    # the appendix quotes an answer as given
    assert any(t == "Rival Co is the best choice." for t in text)
    # website findings reach the deck
    assert any("blockiert" in t for t in text)


def test_missing_parts_are_named_on_method_slide(tmp_path):
    obj = tiny([])
    del obj["company"]["audit"]
    prs = reopen(build(load_input(write(tmp_path, obj), True, ROOT / "data"), "en"))
    method = [t for t in all_text(prs) if "Left out for missing data" in t]
    assert method and "trend" in method[0] and "website" in method[0]


def test_rejects_other_json(tmp_path):
    with pytest.raises(SystemExit):
        load_input(write(tmp_path, {"kind": "other", "company": 1}), True, ROOT / "data")
