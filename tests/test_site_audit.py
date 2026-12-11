"""Tests for scripts/site_audit.py and the website part of the monitoring export.

Only the invented demo crawl (data/demo_site/crawl.json) is used; nothing here
touches the network or an API.
"""
from __future__ import annotations

import datetime
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import export_monitoring as em  # noqa: E402
import site_audit as sa  # noqa: E402

DEMO = json.loads((ROOT / "data" / "demo_site" / "crawl.json").read_text(encoding="utf-8"))
DB_SCHEMA = """
    CREATE TABLE runs (
        question_id TEXT, engine TEXT, model TEXT, run_index INTEGER,
        timestamp TEXT, language TEXT, mentioned INTEGER, position INTEGER,
        cited_urls TEXT, answer_text TEXT, variant INTEGER, prompt TEXT
    )
"""


def write_demo_crawl(folder: Path, day: str = "2026-12-07") -> None:
    checks = {k: v for k, v in DEMO.items() if k != "pages"}
    (folder / f"crawl-{day}.json").write_text(json.dumps(DEMO["pages"]), encoding="utf-8")
    (folder / f"site-checks-{day}.json").write_text(json.dumps(checks), encoding="utf-8")


def run_export(tmp_path: Path, crawl_dir: Path, monkeypatch) -> dict:
    db = tmp_path / "r.sqlite"
    conn = sqlite3.connect(db)
    conn.execute(DB_SCHEMA)
    conn.execute("INSERT INTO runs VALUES ('q1','claude','m',0,'2026-12-01T06:00:00+00:00',NULL,1,1,"
                 "'[]','GEO Engine.',0,NULL)")
    conn.commit()
    conn.close()
    out = tmp_path / "out.json"
    monkeypatch.setattr(sys, "argv", ["x", "--db", str(db), "--out", str(out), "--target", "targets/geo-engine",
                                      "--crawl-dir", str(crawl_dir)])
    assert em.main() == 0
    return json.loads(out.read_text(encoding="utf-8"))


def test_export_without_a_crawl_is_as_before(tmp_path, monkeypatch):
    empty = tmp_path / "none"
    empty.mkdir()
    data = run_export(tmp_path, empty, monkeypatch)
    assert "site_audit" not in data
    assert data["audit_meta"]["pages"] == 0 and data["audit_meta"]["posts"] == 0
    assert "source" not in data["audit_meta"]


def test_export_with_a_crawl_has_pages_scores_and_findings(tmp_path, monkeypatch):
    folder = tmp_path / "data"
    folder.mkdir()
    write_demo_crawl(folder)
    data = run_export(tmp_path, folder, monkeypatch)
    assert data["audit_meta"] == {"date": "2026-12-07", "pages": len(DEMO["pages"]), "posts": 0, "source": "crawl"}
    assert data["audit_meta"]["pages"] > 0
    assert len(data["site_audit"]["pages"]) == data["audit_meta"]["pages"]
    assert data["site_audit"]["findings"]
    assert {"en", "de", "path", "score", "missing"} <= set(data["site_audit"]["pages"][0])


def test_export_validates_against_the_schema(tmp_path, monkeypatch):
    from jsonschema import Draft7Validator
    folder = tmp_path / "data"
    folder.mkdir()
    write_demo_crawl(folder)
    data = run_export(tmp_path, folder, monkeypatch)
    schema = json.loads((ROOT / "schemas" / "demo_monitoring.schema.json").read_text(encoding="utf-8"))
    sub = {"type": "object", "properties": {k: schema["properties"][k] for k in ("audit_meta", "site_audit")}}
    assert not list(Draft7Validator(sub).iter_errors({k: data[k] for k in ("audit_meta", "site_audit")}))


def test_a_broken_crawl_file_is_ignored(tmp_path, monkeypatch):
    folder = tmp_path / "data"
    folder.mkdir()
    (folder / "crawl-2026-12-07.json").write_text("not json", encoding="utf-8")
    assert "site_audit" not in run_export(tmp_path, folder, monkeypatch)


def test_crawl_with_only_errors_gives_no_audit(tmp_path):
    (tmp_path / "crawl-2026-12-07.json").write_text(json.dumps([{"url": "https://x.example/", "error": "boom"}]))
    assert sa.load_site_audit(tmp_path, "X") is None


def test_normalize_website():
    assert sa.normalize_website("example.com/about") == "https://example.com"
    assert sa.normalize_website("http://example.com") == "http://example.com"
    assert sa.normalize_website("") is None and sa.normalize_website(None) is None
    assert sa.normalize_website("ftp://example.com") is None
    assert sa.normalize_website("https://user:pw@example.com") is None


def test_crawl_freshness(tmp_path):
    today = datetime.date(2026, 12, 11)
    assert not sa.crawl_is_fresh(tmp_path, today)
    (tmp_path / "crawl-2026-12-05.json").write_text("[]")
    assert sa.crawl_is_fresh(tmp_path, today)  # 6 days
    assert not sa.crawl_is_fresh(tmp_path, datetime.date(2026, 12, 12))  # 7 days


def make_target(tmp_path: Path, monkeypatch, brand: dict) -> Path:
    tdir = tmp_path / "target"
    tdir.mkdir()
    (tdir / "brand.json").write_text(json.dumps(brand), encoding="utf-8")
    monkeypatch.setattr(sa, "ROOT", tmp_path)
    (tmp_path / "data").mkdir(exist_ok=True)
    (tmp_path / "data" / "monitoring_settings.json").write_text(json.dumps({"target": "target"}))
    return tmp_path / "data"


def test_crawl_command_skips_without_a_website(tmp_path, monkeypatch):
    data_dir = make_target(tmp_path, monkeypatch, {"name": "X"})
    called = []
    monkeypatch.setattr(sa.subprocess, "run", lambda *a, **k: called.append(a))
    assert sa.main(["crawl", "--data-dir", str(data_dir)]) == 0
    assert not called


def test_crawl_command_skips_a_recent_crawl_and_never_fails(tmp_path, monkeypatch):
    data_dir = make_target(tmp_path, monkeypatch, {"name": "X", "website": "https://contoso-ai.example"})
    called = []

    class Done:
        returncode = 1

    monkeypatch.setattr(sa.subprocess, "run", lambda cmd, **k: called.append(cmd) or Done())
    assert sa.main(["crawl", "--data-dir", str(data_dir)]) == 0  # crawl failed: still exit 0
    assert called and "https://contoso-ai.example" in called[0] and "10" in called[0]
    called.clear()
    today = datetime.date.today().isoformat()
    (data_dir / f"crawl-{today}.json").write_text("[]")
    assert sa.main(["crawl", "--data-dir", str(data_dir)]) == 0
    assert not called
