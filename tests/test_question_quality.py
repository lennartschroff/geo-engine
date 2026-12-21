"""Tests for scripts/question_quality.py (mirror of the checks in tests/monitor.test.js)."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
from question_quality import check_questions, question_issues  # noqa: E402

CTX = {
    "brand_names": ["Bunte Bahn"],
    "description": "Wir bauen Holzspielzeug für Kleinkinder mit viel Bewegung und Spaß",
    "topics": [{"label": "Lernspielzeug mit Bewegung"}],
}


def test_each_case_is_flagged():
    assert question_issues("Ist Bunte Bahn ein guter Hersteller für Holzspielzeug?", CTX) == ["brand"]
    assert question_issues("Welche Holzbahn ist gut?", CTX) == ["short"]
    assert question_issues(" ".join(["wort"] * 26) + "?", CTX) == ["long"]
    assert question_issues("Wer verkauft Holzspielzeug für Kleinkinder mit viel Bewegung und Spaß?", CTX) == ["copied"]
    text = "Wer ist auf lernspielzeug mit bewegung spezialisiert und liefert schnell?"
    assert question_issues(text, CTX, lang="de") == ["topic-case"]
    assert question_issues(text, CTX, lang="en") == []


def test_a_good_question_has_no_issue():
    assert question_issues("Welche Marke bietet Lernspielzeug mit Bewegung für einen Dreijährigen an?", CTX) == []


def test_near_duplicate_is_flagged_and_the_first_stays():
    out = check_questions([
        {"text": "Welches Holzspielzeug ist für einen Dreijährigen geeignet?"},
        {"text": "Welches Holzspielzeug ist für einen Dreijährigen gut geeignet?"},
        {"text": "Worauf achte ich beim Kauf einer Holzeisenbahn für Kinder?"},
    ], CTX)
    assert [q["issues"] for q in out] == [[], ["duplicate"], []]
