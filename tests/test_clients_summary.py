"""Tests for scripts/clients_summary.py (fictional fixtures only)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts import clients_summary as cs  # noqa: E402


def week(w, k, n, lo, hi):
    return {"week": w, "n": n, "k": k, "rate": round(100 * k / n), "lo": lo, "hi": hi}


def export(trend, engines=None, competitors=("Fabrikam",)):
    return {
        "results": {f"q{i}": {"competitor": c, "r": "m1"} for i, c in enumerate(competitors)},
        "trend_ci": trend,
        "trend_engines": engines or {"claude": trend},
        "setup": {"brand": {"name": "Contoso AI"}},
    }


def write(root, name, data):
    d = root / f"monitoring-results-{name}"
    d.mkdir(parents=True)
    (d / cs.EXPORT).write_text(json.dumps(data), encoding="utf-8")


def test_normal_client_with_a_clear_change(tmp_path):
    trend = [week("2026-W48", 3, 30, 5, 26), week("2026-W49", 21, 30, 52, 83)]
    write(tmp_path, "acme", export(trend, {"claude": trend, "gemini": [week("2026-W49", 6, 10, 31, 83)]},
                                   ("Fabrikam", "Fabrikam", "Northwind")))
    (row,) = cs.collect(tmp_path, [], "2026-W49")
    assert row["client"] == "acme" and row["brand"] == "Contoso AI" and row["week"] == "2026-W49"
    assert row["named"] == "70%" and row["engines"] == {"claude": "70%", "gpt": "–", "gemini": "60%"}
    assert row["change"] == "↑ +60 pp"
    assert row["competitor"] == "Fabrikam" and row["calls"] == 30 and row["flag"] == ""
    assert row["usd"] > 0


def test_overlapping_ranges_are_not_clear_yet(tmp_path):
    write(tmp_path, "acme", export([week("2026-W48", 3, 10, 10, 60), week("2026-W49", 5, 10, 24, 76)]))
    assert cs.collect(tmp_path, [], "2026-W49")[0]["change"] == "≈ +20 pp · not clear yet"


def test_client_without_previous_week(tmp_path):
    write(tmp_path, "new", export([week("2026-W49", 2, 10, 6, 51)]))
    row = cs.collect(tmp_path, [], "2026-W49")[0]
    assert row["change"] == "–" and row["named"] == "20%"


def test_no_new_check_this_week_is_flagged(tmp_path):
    write(tmp_path, "old", export([week("2026-W47", 2, 10, 6, 51)]))
    assert cs.collect(tmp_path, [], "2026-W49")[0]["flag"] == "no new check this week"


def test_missing_or_broken_export_shows_run_failed(tmp_path):
    (tmp_path / "monitoring-results-empty").mkdir()
    write(tmp_path, "good", export([week("2026-W49", 2, 10, 6, 51)]))
    bad = tmp_path / "monitoring-results-bad"
    bad.mkdir()
    (bad / cs.EXPORT).write_text("{not json")
    rows = {r["client"]: r for r in cs.collect(tmp_path, ["gone"], "2026-W49")}
    assert [rows[n]["failed"] for n in ("bad", "empty", "gone", "good")] == [True, True, True, False]
    assert "| gone | " in cs.table(list(rows.values())) and cs.table([rows["gone"]]).rstrip().endswith("run failed |")


def test_empty_or_absent_folder(tmp_path):
    assert cs.table(cs.collect(tmp_path, [], "2026-W49")) == "No client results found.\n"
    assert cs.table(cs.collect(tmp_path / "nope", [], "2026-W49")) == "No client results found.\n"


def test_table_is_deterministic_and_sorted(tmp_path):
    for name in ("beta", "acme"):
        write(tmp_path, name, export([week("2026-W49", 2, 10, 6, 51)]))
    first = cs.table(cs.collect(tmp_path, [], "2026-W49"))
    assert first == cs.table(cs.collect(tmp_path, [], "2026-W49"))
    lines = first.splitlines()
    assert lines[0].startswith("| Client |") and lines[2].startswith("| acme |") and lines[3].startswith("| beta |")
    assert {len(line.split(" | ")) for line in lines[:1] + lines[2:]} == {len(cs.HEADER)}


def test_iso_week():
    import datetime
    assert cs.iso_week(datetime.date(2026, 12, 7)) == "2026-W50"
