"""Tests for monitoring/seasons.py and the seasonal run list (fictional data)."""
import json
import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from monitoring import run as run_module  # noqa: E402
from monitoring import run_summary as rs  # noqa: E402
from monitoring import seasons  # noqa: E402
from monitoring.run_list import load_run_list  # noqa: E402

OCC = seasons.load_occasions()


def q(season=None, qid="q1"):
    d = {"id": qid, "text": "T"}
    if season:
        d["season"] = season
    return d


@pytest.mark.parametrize("year,expected", [(2024, date(2024, 3, 31)), (2025, date(2025, 4, 20)),
                                           (2026, date(2026, 4, 5)), (2027, date(2027, 3, 28))])
def test_easter_known_years(year, expected):
    assert seasons.easter(year) == expected


def test_window_inside_the_year():
    s = {"occasion": "christmas", "from": "10-15", "to": "12-24"}
    assert seasons.in_season(q(s), date(2026, 10, 15), OCC)
    assert seasons.in_season(q(s), date(2026, 12, 24), OCC)
    assert not seasons.in_season(q(s), date(2026, 10, 14), OCC)
    assert not seasons.in_season(q(s), date(2026, 12, 25), OCC)


def test_window_across_the_year_end():
    s = {"occasion": "back_to_work", "from": "12-27", "to": "01-31"}
    for d in (date(2026, 12, 27), date(2026, 12, 31), date(2027, 1, 1), date(2027, 1, 31)):
        assert seasons.in_season(q(s), d, OCC)
    for d in (date(2026, 12, 26), date(2027, 2, 1), date(2026, 7, 1)):
        assert not seasons.in_season(q(s), d, OCC)


def test_easter_window_is_computed_per_year():
    s = {"occasion": "easter"}
    assert seasons.in_season(q(s), date(2026, 4, 5), OCC)
    assert not seasons.in_season(q(s), date(2026, 4, 6), OCC)
    assert seasons.in_season(q(s), date(2025, 4, 20), OCC)
    assert not seasons.in_season(q(s), date(2025, 4, 21), OCC)


def test_calendar_window_used_without_from_to_and_no_season_means_all_year():
    assert seasons.in_season(q({"occasion": "black_friday"}), date(2026, 11, 20), OCC)
    assert not seasons.in_season(q({"occasion": "black_friday"}), date(2026, 5, 20), OCC)
    assert seasons.in_season(q(), date(2026, 5, 20), OCC)


def test_unknown_occasion_without_window_raises():
    with pytest.raises(ValueError):
        seasons.in_season(q({"occasion": "nope"}), date(2026, 5, 20), OCC)


def test_next_start():
    s = {"occasion": "christmas", "from": "10-15", "to": "12-24"}
    assert seasons.next_start(s, date(2026, 5, 1), OCC) == date(2026, 10, 15)
    assert seasons.next_start(s, date(2026, 11, 1), OCC) == date(2026, 11, 1)
    assert seasons.next_start(s, date(2026, 12, 30), OCC) == date(2027, 10, 15)


def test_changes_started_and_paused():
    s = {"occasion": "christmas", "from": "10-15", "to": "12-24"}
    qs = [q(s, "a"), q(None, "b")]
    assert [x["id"] for x in seasons.changes(qs, date(2026, 10, 19), OCC)[0]] == ["a"]
    assert [x["id"] for x in seasons.changes(qs, date(2026, 12, 28), OCC)[1]] == ["a"]
    assert seasons.changes(qs, date(2026, 11, 20), OCC) == ([], [])


def test_run_list_keeps_season_and_run_asks_only_in_window(tmp_path, monkeypatch):
    monkeypatch.setattr(run_module, "ROOT", tmp_path)
    t = tmp_path / "t"
    t.mkdir()
    s = {"occasion": "christmas", "from": "10-15", "to": "12-24"}
    (t / "questions.json").write_text(json.dumps([q(None, "q1")]))
    (t / "run_list.json").write_text(json.dumps({"questions": [q(None, "q1"), q(s, "q2")]}))
    assert load_run_list(t)[1]["season"] == s
    ids = lambda d: [x["id"] for x in run_module.load_questions(None, data_dir="t", today=d)]  # noqa: E731
    assert ids(date(2026, 11, 1)) == ["q1", "q2"]
    assert ids(date(2026, 3, 1)) == ["q1"]
    # explicit ids are always asked
    assert [x["id"] for x in run_module.load_questions(["q2"], data_dir="t", today=date(2026, 3, 1))] == ["q2"]


def test_summary_lists_started_and_paused(tmp_path, monkeypatch):
    monkeypatch.setattr(rs, "ROOT", tmp_path)
    s = {"occasion": "christmas", "from": "10-15", "to": "12-24"}
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "questions.json").write_text(json.dumps([q(s, "q9")]))
    assert rs.seasonal_lines({}, date(2026, 10, 19)) == ["**Seasonal questions started this week:** q9 (christmas)"]
    assert rs.seasonal_lines({}, date(2026, 12, 28)) == ["**Seasonal questions paused this week:** q9 (christmas)"]
    assert rs.seasonal_lines({}, date(2026, 11, 20)) == []
