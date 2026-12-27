"""Unit tests for scripts/export_monitoring.py."""
from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
from export_monitoring import (  # noqa: E402
    HISTORY_CHECKS,
    build_answers,
    build_cited_sources,
    build_history,
    build_results,
    build_trend,
    build_trend_engines,
    build_week_cells,
    latest_per_question_engine,
    merge_answers,
    wilson,
)

SCHEMA = """
    CREATE TABLE runs (
        question_id TEXT, engine TEXT, model TEXT, run_index INTEGER,
        timestamp TEXT, language TEXT, mentioned INTEGER, position INTEGER,
        cited_urls TEXT, answer_text TEXT
    )
"""


def row(question_id, engine, timestamp, mentioned, position=None, cited_urls=None):
    """Shorthand for one runs-table row as a dict, with sensible defaults."""
    return {
        "question_id": question_id, "engine": engine, "timestamp": timestamp,
        "mentioned": mentioned, "position": position, "cited_urls": cited_urls or [],
    }


def make_db(rows):
    """In-memory SQLite DB with the given row dicts inserted, row_factory set."""
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute(SCHEMA)
    for r in rows:
        conn.execute(
            "INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?)",
            (r["question_id"], r["engine"], "claude-sonnet-5", 0,
             r["timestamp"], None, r["mentioned"], r["position"],
             json.dumps(r["cited_urls"]), ""),
        )
    conn.commit()
    return conn.execute("SELECT * FROM runs").fetchall()


class TestLatestPerQuestionEngine:
    def test_picks_the_most_recent_row(self):
        rows = make_db([
            row("q1", "claude", "2026-01-01T00:00:00", mentioned=0),
            row("q1", "claude", "2026-01-02T00:00:00", mentioned=1, position=1),
        ])
        latest = latest_per_question_engine(rows)
        assert latest[("q1", "claude")]["timestamp"] == "2026-01-02T00:00:00"

    def test_separates_different_engines(self):
        rows = make_db([
            row("q1", "claude", "t1", mentioned=1, position=2),
            row("q1", "gpt", "t1", mentioned=0),
        ])
        latest = latest_per_question_engine(rows)
        assert set(latest.keys()) == {("q1", "claude"), ("q1", "gpt")}


class TestBuildResults:
    def test_absent_engine_gets_a_code(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=0)])
        results = build_results(latest_per_question_engine(rows), own_domain="brand.example")
        assert results["q1"]["r"] == "a n n"

    def test_mentioned_but_not_cited_gets_m_code_with_position(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=1, position=3, cited_urls=["other.example"])])
        results = build_results(latest_per_question_engine(rows), own_domain="brand.example")
        assert results["q1"]["r"] == "m3 n n"

    def test_mentioned_and_cited_gets_c_code(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=1, position=1,
                             cited_urls=["brand.example", "other.example"])])
        results = build_results(latest_per_question_engine(rows), own_domain="brand.example")
        assert results["q1"]["r"] == "c1 n n"

    def test_missing_engine_entirely_gets_not_run(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=1, position=1)])
        results = build_results(latest_per_question_engine(rows), own_domain="")
        assert results["q1"]["r"] == "m1 n n"

    def test_competitor_is_null_without_competitor_list(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=0)])
        results = build_results(latest_per_question_engine(rows), own_domain="")
        assert results["q1"]["competitor"] is None

    def test_empty_own_domain_never_matches_as_cited(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=1, position=1, cited_urls=["anything.example"])])
        results = build_results(latest_per_question_engine(rows), own_domain="")
        assert results["q1"]["r"].startswith("m1")


class TestBuildCitedSources:
    def test_counts_citations_and_distinct_questions_per_domain(self):
        rows = make_db([
            row("q1", "claude", "t1", mentioned=0, cited_urls=["a.example"]),
            row("q2", "claude", "t1", mentioned=0, cited_urls=["a.example", "b.example"]),
        ])
        sources = build_cited_sources(rows)
        by_name = {s["name"]: s for s in sources}
        assert by_name["a.example"]["cites"] == 2
        assert by_name["a.example"]["qs"] == 2
        assert by_name["b.example"]["cites"] == 1
        assert by_name["b.example"]["qs"] == 1

    def test_known_domain_gets_classified_kind(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=0, cited_urls=["wikipedia.org"])])
        sources = build_cited_sources(rows)
        assert sources[0]["kind"] == "wiki"

    def test_subdomain_of_known_domain_and_own_site(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=0, cited_urls=["en.wikipedia.org", "www.acme.example"])])
        by_name = {s["name"]: s for s in build_cited_sources(rows, "acme.example")}
        assert by_name["en.wikipedia.org"]["kind"] == "wiki"
        assert by_name["www.acme.example"]["kind"] == "own"
        assert by_name["www.acme.example"]["present"] is True

    def test_unknown_domain_defaults_to_portal(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=0, cited_urls=["totally-unknown-site.example"])])
        sources = build_cited_sources(rows)
        assert sources[0]["kind"] == "portal"

    def test_sorted_by_cites_descending(self):
        rows = make_db([
            row("q1", "claude", "t1", mentioned=0, cited_urls=["rare.example"]),
            row("q2", "claude", "t1", mentioned=0, cited_urls=["common.example"]),
            row("q3", "claude", "t1", mentioned=0, cited_urls=["common.example"]),
        ])
        sources = build_cited_sources(rows)
        assert sources[0]["name"] == "common.example"

    def test_no_citations_returns_empty_list(self):
        rows = make_db([row("q1", "claude", "t1", mentioned=0, cited_urls=[])])
        assert build_cited_sources(rows) == []


V2_SCHEMA = SCHEMA.replace("answer_text TEXT", "answer_text TEXT, variant INTEGER, question_text TEXT")


def make_v2_db(rows):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute(V2_SCHEMA)
    for r in rows:
        conn.execute(
            "INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (r["question_id"], r["engine"], "m", 0, r["timestamp"], None, r["mentioned"], None, "[]",
             r.get("text", ""), r.get("variant", 0), r.get("prompt")),
        )
    return conn.execute("SELECT * FROM runs").fetchall()


class TestCompetitorDetection:
    def test_first_named_competitor_is_reported(self):
        rows = make_v2_db([{"question_id": "q1", "engine": "claude", "timestamp": "2026-11-23T06:00:00",
                            "mentioned": 0, "text": "Try Matomo or Umami; Matomo is popular."}])
        results = build_results(latest_per_question_engine(rows), "", ["Plausible"], ["Umami", "Matomo"])
        assert results["q1"]["competitor"] == "Matomo"


class TestWilson:
    def test_zero_trials(self):
        assert wilson(0, 0) == (0.0, 0.0)

    def test_known_value(self):
        lo, hi = wilson(10, 100)  # textbook: 5.5% .. 17.4%
        assert round(lo, 3) == 0.055 and round(hi, 3) == 0.174

    def test_bounds_stay_in_unit_interval(self):
        assert wilson(0, 5)[0] == 0.0 and wilson(5, 5)[1] == 1.0


class TestBuildTrend:
    def test_groups_by_iso_week_with_interval(self):
        rows = make_v2_db(
            [{"question_id": "q1", "engine": "claude", "timestamp": "2026-11-23T06:00:00+00:00", "mentioned": m}
             for m in (1, 0, 0, 0)]
            + [{"question_id": "q1", "engine": "claude", "timestamp": "2026-11-30T06:00:00+00:00", "mentioned": 1}]
        )
        trend = build_trend(rows)
        assert [t["week"] for t in trend] == ["2026-W48", "2026-W49"]
        assert trend[0]["rate"] == 25 and trend[0]["n"] == 4 and trend[0]["lo"] < 25 < trend[0]["hi"]


class TestWithoutAboutBrand:
    def test_about_brand_questions_stay_out_of_the_visibility_rate(self):
        from export_monitoring import without_about_brand
        rows = make_v2_db([
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-23T06:00:00+00:00", "mentioned": 0},
            {"question_id": "q9", "engine": "claude", "timestamp": "2026-11-23T06:00:00+00:00", "mentioned": 1},
        ])
        questions = [{"id": "q1"}, {"id": "q9", "about_brand": True}]
        counted = without_about_brand(rows, questions)
        assert [r["question_id"] for r in counted] == ["q1"]
        assert build_trend(counted)[0]["rate"] == 0
        assert build_trend(rows)[0]["rate"] == 50

    def test_without_flags_nothing_changes(self):
        from export_monitoring import without_about_brand
        rows = make_v2_db([
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-23T06:00:00+00:00", "mentioned": 1}])
        assert without_about_brand(rows, [{"id": "q1"}]) == rows


class TestBuildTrendEngines:
    def test_one_series_per_engine_in_fixed_order(self):
        rows = make_v2_db([
            {"question_id": "q1", "engine": "gemini", "timestamp": "2026-11-23T06:00:00+00:00", "mentioned": 1},
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-23T06:00:00+00:00", "mentioned": 0},
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-30T06:00:00+00:00", "mentioned": 1},
        ])
        out = build_trend_engines(rows)
        assert list(out) == ["claude", "gemini"]
        assert [w["rate"] for w in out["claude"]] == [0, 100]
        assert out["gemini"][0]["rate"] == 100


class TestBuildAnswers:
    def test_latest_per_engine_and_variant_with_prompt(self):
        rows = make_v2_db([
            {"question_id": "q1", "engine": "gemini", "timestamp": "2026-11-16T06", "mentioned": 0, "text": "old"},
            {"question_id": "q1", "engine": "gemini", "timestamp": "2026-11-23T06", "mentioned": 0, "text": "new"},
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-23T06", "mentioned": 0, "text": "c"},
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-23T06", "mentioned": 0, "text": "v",
             "variant": 1, "prompt": "Quick question: Q?"},
        ])
        out = build_answers(rows)["q1"]
        assert [(a["engine"], a["variant"], a["text"]) for a in out] == [
            ("claude", 0, "c"), ("gemini", 0, "new"), ("claude", 1, "v")]
        assert out[2]["prompt"] == "Quick question: Q?"


class TestBuildHistory:
    def rows(self):
        return make_v2_db([
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-17T06", "mentioned": 0, "text": "x" * 900},
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-17T09", "mentioned": 0,
             "text": "same day, later"},
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-12-01T06", "mentioned": 1, "text": "now"},
            {"question_id": "q1", "engine": "claude", "timestamp": "2026-11-10T06", "mentioned": 0, "text": "v",
             "variant": 1},
        ])

    def test_older_answers_are_marked_and_short_and_latest_is_not_repeated(self):
        rows = self.rows()
        history = build_history(rows, build_answers(rows))["q1"]
        assert [(a["date"], a["named"], a["older"], a["variant"]) for a in history] == [("2026-11-17", False, True, 0)]
        assert history[0]["text"] == "same day, later"  # one answer per day, the last one

    def test_text_is_cut(self):
        rows = make_v2_db([
            {"question_id": "q1", "engine": "gpt", "timestamp": "2026-11-17T06", "mentioned": 0, "text": "x" * 900},
            {"question_id": "q1", "engine": "gpt", "timestamp": "2026-12-01T06", "mentioned": 1, "text": "now"},
        ])
        assert len(build_history(rows, build_answers(rows))["q1"][0]["text"]) == 401

    def test_cap_per_question_and_assistant(self):
        days = [f"2026-10-{d:02d}T06" for d in range(1, 21)] + ["2026-12-01T06"]
        rows = make_v2_db([{"question_id": "q1", "engine": "gpt", "timestamp": t, "mentioned": 0} for t in days])
        history = build_history(rows, build_answers(rows))["q1"]
        assert len(history) == HISTORY_CHECKS and history[-1]["date"] == "2026-10-20"

    def test_merged_answers_keep_the_latest_first_with_no_older_flag(self):
        rows = self.rows()
        latest = build_answers(rows)
        merged = merge_answers(latest, build_history(rows, latest))["q1"]
        assert [a.get("older", False) for a in merged] == [False, False, True]
        assert merged[0]["date"] == "2026-12-01"

    def test_export_has_an_answer_before_and_after_a_publication_date(self, tmp_path, monkeypatch):
        import export_monitoring as em
        db = tmp_path / "r.sqlite"
        conn = sqlite3.connect(db)
        conn.execute(V2_SCHEMA)
        for ts, m in (("2026-11-17T06:00:00+00:00", 0), ("2026-12-01T06:00:00+00:00", 1)):
            conn.execute("INSERT INTO runs VALUES ('q1','claude','m',0,?,NULL,?,1,'[]','GEO Engine answer',0,NULL)",
                         (ts, m))
        conn.commit()
        conn.close()
        out = tmp_path / "out.json"
        monkeypatch.setattr(sys, "argv", ["x", "--db", str(db), "--out", str(out), "--target", "targets/geo-engine"])
        assert em.main() == 0
        answers = json.loads(out.read_text())["answers"]["q1"]
        assert [(a["date"], a["named"], bool(a.get("older"))) for a in answers] == [
            ("2026-12-01", True, False), ("2026-11-17", False, True)]


class TestExportMain:
    def test_export_uses_target_and_includes_setup(self, tmp_path, monkeypatch):
        import export_monitoring as em
        db = tmp_path / "r.sqlite"
        conn = sqlite3.connect(db)
        conn.execute(V2_SCHEMA)
        conn.execute("INSERT INTO runs VALUES ('q1','claude','m',0,'2026-11-23T06:00:00+00:00',NULL,1,1,"
                     "'[\"lennartschroff.github.io\"]','GEO Engine is an open-source tool. Peec too.',0,NULL)")
        conn.commit()
        conn.close()
        out = tmp_path / "out.json"
        monkeypatch.setattr(sys, "argv", ["x", "--db", str(db), "--out", str(out), "--target", "targets/geo-engine"])
        assert em.main() == 0
        data = json.loads(out.read_text())
        assert data["setup"]["brand"]["name"] == "GEO Engine"
        assert len(data["setup"]["questions"]) == 15
        # The app rebuilds rows (and the outside-sites list) from these fields.
        assert data["answers"]["q1"][0]["cited"] == ["lennartschroff.github.io"]
        assert data["answers"]["q1"][0]["named"] is True
        assert data["results"]["q1"] == {"competitor": "Peec", "r": "c1 n n"}


class TestBuildSetup:
    QS = [{"id": "q1", "text": "A", "categories": ["x"], "key": True},
          {"id": "q2", "text": "B", "categories": ["x"], "key": False}]

    def test_without_run_list_setup_is_unchanged(self):
        from export_monitoring import build_setup
        s = build_setup({"name": "B"}, [], self.QS, None)
        assert s["questions"] == self.QS and "run_list" not in s

    def test_run_list_adds_custom_questions_and_ids(self):
        from export_monitoring import build_setup
        rl = [{"id": "q2", "text": "B", "categories": ["x"]}, {"id": "c1", "text": "Mine", "categories": ["x"]}]
        s = build_setup({"name": "B"}, [], self.QS, rl)
        assert [q["id"] for q in s["questions"]] == ["q1", "q2", "c1"]
        assert s["questions"][2]["custom"] is True and s["questions"][2]["key"] is False
        assert s["run_list"] == ["q2", "c1"]

    def test_proof_start_is_carried_into_the_setup(self):
        from export_monitoring import build_setup
        s = build_setup({"name": "B"}, [], self.QS, None, {"_comment": "x", "start": "2026-12-14"})
        assert s["proof"] == {"start": "2026-12-14"}
        assert "proof" not in build_setup({"name": "B"}, [], self.QS, None, None)

    def test_load_proof_reads_the_targets_file(self, tmp_path):
        from export_monitoring import load_proof
        assert load_proof(tmp_path) is None
        (tmp_path / "proof.json").write_text('{"start": "2026-12-14"}', encoding="utf-8")
        assert load_proof(tmp_path) == {"start": "2026-12-14"}


class TestRadarSection:
    def _db(self, tmp_path, queries):
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        import monitoring.run as run_module
        db = tmp_path / "r.sqlite"
        conn = sqlite3.connect(db)
        run_module.ensure_schema(conn)
        conn.execute("INSERT INTO runs (question_id, engine, model, run_index, timestamp, mentioned, cited_urls, "
                     "answer_text, search_queries) VALUES ('q1','claude','m',0,'2026-11-23T06:00:00',0,'[]','a',?)",
                     (json.dumps(queries),))
        conn.commit()
        conn.close()
        return db

    def test_included_when_there_are_candidates(self, tmp_path):
        import export_monitoring as em
        section = em.build_radar(self._db(tmp_path, ["agent evaluation metrics"]), "data")
        assert section["candidates"][0]["query"] == "agent evaluation metrics"

    def test_none_when_nothing_on_the_radar(self, tmp_path):
        import export_monitoring as em
        assert em.build_radar(self._db(tmp_path, []), "data") is None

    def test_radar_error_does_not_break_export(self, tmp_path, monkeypatch, capsys):
        import export_monitoring as em

        import monitoring.radar as radar
        monkeypatch.setattr(radar, "export", lambda conn, d: (_ for _ in ()).throw(RuntimeError("boom")))
        assert em.build_radar(self._db(tmp_path, ["x y"]), "data") is None
        assert "radar section skipped: boom" in capsys.readouterr().err

    def test_radar_only_database_still_exports(self, tmp_path, monkeypatch):
        import export_monitoring as em

        import monitoring.radar_sources as rs
        db = tmp_path / "radar.sqlite"
        conn = sqlite3.connect(db)
        rs.ensure_tables(conn)
        rs.store_count(conn, rs.Count("hackernews", "llms.txt", 5, 2.0), "2026-11-23")
        conn.commit()
        conn.close()
        out = tmp_path / "export.json"
        argv = ["export_monitoring.py", "--db", str(db), "--out", str(out), "--target", "data"]
        monkeypatch.setattr(sys, "argv", argv)
        assert em.main() == 0
        data = json.loads(out.read_text())
        assert data["results"] == {} and data["radar"]["topics"][0]["term"] == "llms.txt"


def test_known_kinds_match_the_app():
    """monitor.js classifies sources in the browser; both sides must agree."""
    import re

    import export_monitoring as em
    js = (Path(__file__).resolve().parent.parent / "app" / "monitor.js").read_text(encoding="utf-8")
    body = re.search(r"const KNOWN_KINDS = \{(.*?)\};", js, re.S).group(1)
    pairs = dict(re.findall(r"'([^']+)':\s*'([^']+)'", body))
    assert pairs == em.KNOWN_KINDS


class TestSearches:
    def _rows(self, tmp_path):
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        import monitoring.run as run_module
        conn = sqlite3.connect(tmp_path / "s.sqlite")
        conn.row_factory = sqlite3.Row
        run_module.ensure_schema(conn)
        sql = ("INSERT INTO runs (question_id, engine, model, run_index, timestamp, mentioned, cited_urls, "
               "answer_text, variant, search_queries) VALUES ('q1',?,'m',0,?,0,'[]','a',?,?)")
        for engine, when, variant, queries in [
            ("claude", "2026-12-01T06:00:00", 0, ["Geo tools", "geo   audit"]),
            ("claude", "2026-12-08T06:00:00", 0, ["geo tools"]),
            ("claude", "2026-12-08T06:00:00", 1, ["only rephrased"]),
            ("gpt", "2026-12-08T06:00:00", 0, []),
        ]:
            conn.execute(sql, (engine, when, variant, json.dumps(queries)))
        conn.execute("INSERT INTO runs (question_id, engine, model, run_index, timestamp, mentioned, cited_urls, "
                     "answer_text, variant, search_queries) "
                     "VALUES ('q1','gemini','m',0,'2026-12-08T06:00:00',0,'[]','a',0,NULL)")
        return conn.execute("SELECT * FROM runs").fetchall()

    def test_queries_are_deduplicated_counted_and_sorted(self, tmp_path):
        import export_monitoring as em
        searches = em.build_searches(self._rows(tmp_path))
        assert searches[("q1", "claude")][:2] == [{"q": "Geo tools", "n": 2}, {"q": "geo audit", "n": 1}]
        assert ("q1", "gpt") not in searches and ("q1", "gemini") not in searches

    def test_exported_on_the_latest_original_answer_only(self, tmp_path):
        import export_monitoring as em
        answers = em.build_answers(self._rows(tmp_path))["q1"]
        by = {(a["engine"], a["variant"]): a for a in answers}
        assert by[("claude", 0)]["searches"][0] == {"q": "Geo tools", "n": 2}
        assert "searches" not in by[("claude", 1)]
        assert "searches" not in by[("gpt", 0)] and "searches" not in by[("gemini", 0)]

    def test_old_database_without_the_column(self):
        import export_monitoring as em
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE runs (question_id TEXT, engine TEXT)")
        conn.execute("INSERT INTO runs VALUES ('q1','claude')")
        assert em.build_searches(conn.execute("SELECT * FROM runs").fetchall()) == {}


class TestBuildWeekCells:
    def test_cells_and_models_per_week_aligned_with_the_trend(self):
        rows = make_db([
            row("q1", "claude", "2026-12-01T10:00:00", 1),
            row("q1", "claude", "2026-12-02T10:00:00", 0),
            row("q2", "gpt", "2026-12-08T10:00:00", 1),
        ])
        rows = list(rows) + [{"question_id": "q1", "engine": "claude", "timestamp": "2026-12-08T11:00:00",
                              "mentioned": 0, "variant": 0, "carried": True}]  # carried: no model
        cells = build_week_cells(rows)
        assert [w["week"] for w in cells] == [w["week"] for w in build_trend(rows)] == ["2026-W49", "2026-W50"]
        assert cells[0]["cells"] == {"q1": {"claude": [1, 2]}}
        assert cells[0]["models"] == {"claude": ["claude-sonnet-5"]}
        assert cells[1]["cells"] == {"q1": {"claude": [0, 1]}, "q2": {"gpt": [1, 1]}}
        assert cells[1]["models"] == {"gpt": ["claude-sonnet-5"]}
