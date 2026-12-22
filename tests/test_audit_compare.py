"""audit_compare.py must give exactly what compareAudits in app/core.js gives (shared cases)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import audit_compare as ac  # noqa: E402

CASES = json.loads((Path(__file__).parent / "fixtures" / "audit_compare_cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_matches_javascript(case):
    assert ac.compare_audits(case["before"], case["after"]) == case["expected"]


def test_tolerance_can_be_overridden():
    a = {"pages": [{"path": "/a", "en": "a", "de": "a", "score": 50, "missing": []}], "findings": []}
    b = {"pages": [{"path": "/a", "en": "a", "de": "a", "score": 60, "missing": []}], "findings": []}
    assert ac.compare_audits(a, b)["overall"]["verdict"] == "better"
    assert ac.compare_audits(a, b, 10)["overall"]["verdict"] == "same"


def test_text_lists_every_section():
    case = next(c for c in CASES if c["name"] == "new and removed pages")
    text = ac.comparison_text(case["expected"])
    assert "Overall score: 36 -> 72" in text
    assert "New pages:" in text and "Pages no longer found:" in text
    crit = next(c for c in CASES if "critical" in c["name"])
    ctext = ac.comparison_text(crit["expected"])
    assert "New critical findings:" in ctext and "Critical findings gone:" in ctext
