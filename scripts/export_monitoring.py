"""Exports monitoring/runs.sqlite into a JSON file shaped like
data/demo_monitoring.json, for loading into the app's own-brand mode via
the file picker on the Sources tab — this is what finally makes a real
monitoring run visible in the UI (see TASKS.md C5; monitoring/run.py
writes real rows, but nothing read them into the app until this script).

Takes the most recent run per (question_id, engine) as that engine's
current status — a documented simplification, not an average across runs.
Engines with no real data yet for a question get "n" (not run), distinct
from "a" (checked, confirmed absent) — see app/core.js parseResult().

"competitor" is the first competitor (data/competitors.json) named in the
latest original answer, re-detected from the stored answer text, or null.

Also exported (all optional in the schema, so older exports still load):
- "answers": latest answer text per question/engine/variant (TASKS.md D1),
  so the app can show it with brand/competitor mentions highlighted. Followed
  by the answers of the last checks (marked "older": true, short text), so a
  published page can show before / after; the app shows only the latest one.
  Latest original answers also carry "searches": the assistant's own web
  searches for that question, [{"q": text, "n": times}] (issue #64).
- "competitors": the names used for highlighting and share of voice (D2).
- "trend_ci": mention rate per ISO week with a 95% Wilson interval (D3);
- "trend_engines": the same weekly series per assistant (engine id -> list), for the report;
  "trend" gets the same rates as plain numbers for the existing chart.
- "site_audit": page scores and findings of the newest free website crawl
  (scripts/site_audit.py), with "audit_meta" carrying the real page count;
  without a crawl file both stay as before (0 pages).
- "week_cells": per ISO week (same order as "trend_ci") which questions were
  answered by which assistants with which models, as [mentioned, answers] per
  question and assistant. The app warns when two weeks are not comparable and
  then compares only the overlap (core.js weekChanges / comparableTrend).
- "radar": Question Radar candidates, topic momentum and hit rate
  (monitoring/radar.py, TASKS.md Epic H), when there is anything on it.

Usage:
    python monitoring/run.py --questions q1,q2,q3 --engines claude --runs 1 --yes
    python scripts/export_monitoring.py   # reads monitoring/runs.sqlite by default
"""
from __future__ import annotations

import argparse
import datetime
import json
import sqlite3
import sys
from collections import defaultdict
from math import sqrt
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from monitoring.assistant_plan import with_settled  # noqa: E402
from monitoring.mention_detection import detect_mention  # noqa: E402
from monitoring.run_list import load_run_list  # noqa: E402

sys.path.insert(0, str(ROOT / "scripts"))
from site_audit import load_site_audit  # noqa: E402

MAX_ANSWER_CHARS = 6000
ENGINE_ORDER = ["claude", "gpt", "gemini"]
# Older answers exported next to the latest ones (see build_history); the same
# numbers as HISTORY_* in app/monitor.js.
HISTORY_CHECKS = 8
HISTORY_MAX_ROWS = 1500
HISTORY_ANSWER_CHARS = 400
# At most this many distinct search queries per question and assistant.
MAX_SEARCHES = 12

# Best-effort domain -> "kind" classification for cited_sources; an unlisted
# domain is "portal". Same list as KNOWN_KINDS in app/monitor.js. [heuristic]
KNOWN_KINDS = {
    "wikipedia.org": "wiki",
    "wikidata.org": "wiki",
    "linkedin.com": "social",
    "twitter.com": "social",
    "x.com": "social",
    "youtube.com": "social",
    "facebook.com": "social",
    "instagram.com": "social",
    "xing.com": "social",
    "reddit.com": "community",
    "quora.com": "community",
    "stackoverflow.com": "community",
    "stackexchange.com": "community",
    "github.com": "community",
    "news.ycombinator.com": "community",
    "gutefrage.net": "community",
    "g2.com": "ranking",
    "capterra.com": "ranking",
    "capterra.de": "ranking",
    "trustpilot.com": "ranking",
    "clutch.co": "ranking",
    "gartner.com": "ranking",
    "omr.com": "ranking",
    "kununu.com": "ranking",
    "producthunt.com": "ranking",
    "medium.com": "media",
    "forbes.com": "media",
    "techcrunch.com": "media",
    "theverge.com": "media",
    "heise.de": "media",
    "t3n.de": "media",
    "golem.de": "media",
    "handelsblatt.com": "media",
    "arxiv.org": "science",
    "statista.com": "study",
}


def latest_per_question_engine(rows: list[sqlite3.Row]) -> dict[tuple[str, str], sqlite3.Row]:
    """Picks the most recent row (by timestamp) per (question_id, engine)."""
    latest: dict[tuple[str, str], sqlite3.Row] = {}
    for row in rows:
        key = (row["question_id"], row["engine"])
        if key not in latest or row["timestamp"] > latest[key]["timestamp"]:
            latest[key] = row
    return latest


def without_about_brand(rows: list[sqlite3.Row], questions: list[dict]) -> list[sqlite3.Row]:
    """Rows of questions that are not about the brand itself. Questions like
    "What is <brand>?" expect the brand to be named, so they stay out of the
    visibility rate and the source counts. Mirrors excludeAbout in app/monitor.js."""
    about = {q["id"] for q in questions if q.get("about_brand")}
    return [r for r in rows if r["question_id"] not in about] if about else rows


def target_from_settings() -> str:
    path = ROOT / "data" / "monitoring_settings.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8")).get("target", "data")
    return "data"


def first_competitor(rows: list[sqlite3.Row], brand_aliases: list[str], competitors: list[str]) -> str | None:
    """First competitor named across these answers (claude, gpt, gemini order)."""
    for row in sorted(rows, key=lambda r: ENGINE_ORDER.index(r["engine"]) if r["engine"] in ENGINE_ORDER else 9):
        names = detect_mention(row["answer_text"], brand_aliases, competitors).providers_mentioned
        named = [n for n in names if n != "(brand)"]
        if named:
            return named[0]
    return None


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """95% Wilson score interval for k successes in n trials, as fractions.
    Better than the normal approximation at small n and rates near 0/100%,
    which is exactly this data (dozens of answers a week, low mention rates)."""
    if n == 0:
        return 0.0, 0.0
    p = k / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return max(0.0, centre - half), min(1.0, centre + half)


def build_trend(rows: list[sqlite3.Row]) -> list[dict]:
    """Mention rate per ISO week over all answers that week (all engines,
    original wording and variants), with a 95% interval -- answers vary run
    to run, so a week-over-week change only means something when the
    intervals don't overlap."""
    weeks: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for row in rows:
        iso = datetime.datetime.fromisoformat(row["timestamp"]).isocalendar()
        key = f"{iso.year}-W{iso.week:02d}"
        weeks[key][0] += int(row["mentioned"])
        weeks[key][1] += 1
    out = []
    for week in sorted(weeks):
        k, n = weeks[week]
        lo, hi = wilson(k, n)
        out.append({"week": week, "n": n, "k": k, "rate": round(100 * k / n),
                    "lo": round(100 * lo), "hi": round(100 * hi)})
    return out


def _row_get(row, key, default=None):
    try:
        return row[key]
    except (KeyError, IndexError):
        return default


def build_week_cells(rows: list[sqlite3.Row]) -> list[dict]:
    """Per ISO week (same weeks and order as build_trend) the cells the rate is
    made of: {question_id: {engine: [mentioned, answers]}} and the models used
    per assistant. Carried answers (assistant_plan.with_settled) count as cells
    but name no model. Mirrors buildWeekCells in app/monitor.js."""
    weeks: dict[str, dict] = {}
    for row in rows:
        iso = datetime.datetime.fromisoformat(row["timestamp"]).isocalendar()
        w = weeks.setdefault(f"{iso.year}-W{iso.week:02d}", {"cells": {}, "models": {}})
        cell = w["cells"].setdefault(row["question_id"], {}).setdefault(row["engine"], [0, 0])
        cell[0] += int(row["mentioned"])
        cell[1] += 1
        model = _row_get(row, "model")
        if model and model not in w["models"].setdefault(row["engine"], []):
            w["models"][row["engine"]].append(model)
    return [{"week": k, "models": {e: sorted(m) for e, m in sorted(v["models"].items())},
             "cells": {q: dict(sorted(e.items())) for q, e in sorted(v["cells"].items())}}
            for k, v in sorted(weeks.items())]


def build_trend_engines(rows: list[sqlite3.Row]) -> dict[str, list[dict]]:
    """build_trend per assistant, so a report can compare each one with its
    previous check. Mirrors buildTrendEngines in app/monitor.js."""
    engines = sorted({r["engine"] for r in rows},
                     key=lambda e: ENGINE_ORDER.index(e) if e in ENGINE_ORDER else 9)
    return {e: build_trend([r for r in rows if r["engine"] == e]) for e in engines}


def build_searches(rows: list[sqlite3.Row]) -> dict[tuple[str, str], list[dict]]:
    """The assistants' own web searches per (question, engine): over all stored
    rows (every run and wording), deduplicated ignoring case and spacing, with
    how often each was run, most frequent first. Shown under the answers; they
    tell what a page has to be written for. Mirrors buildSearches in app/monitor.js."""
    counts: dict[tuple[str, str], dict[str, list]] = defaultdict(dict)
    for row in rows:
        if "search_queries" not in row.keys():
            continue
        try:
            queries = json.loads(row["search_queries"] or "[]")
        except ValueError:
            continue
        for query in queries if isinstance(queries, list) else []:
            if not isinstance(query, str):
                continue
            text = " ".join(query.split())
            if not text:
                continue
            entry = counts[(row["question_id"], row["engine"])].setdefault(text.lower(), [text, 0])
            entry[1] += 1
    return {key: [{"q": t, "n": n} for t, n in sorted(found.values(), key=lambda e: -e[1])[:MAX_SEARCHES]]
            for key, found in counts.items()}


def build_answers(rows: list[sqlite3.Row]) -> dict[str, list[dict]]:
    """Latest answer per (question, engine, variant), for the answer viewer."""
    searches = build_searches(rows)
    latest: dict[tuple[str, str, int], sqlite3.Row] = {}
    for row in rows:
        variant = row["variant"] if "variant" in row.keys() else 0
        key = (row["question_id"], row["engine"], variant)
        if key not in latest or row["timestamp"] > latest[key]["timestamp"]:
            latest[key] = row
    out: dict[str, list[dict]] = defaultdict(list)
    for (qid, engine, variant), row in sorted(latest.items(), key=lambda kv: (
            kv[0][0], kv[0][2], ENGINE_ORDER.index(kv[0][1]) if kv[0][1] in ENGINE_ORDER else 9)):
        prompt = row["question_text"] if "question_text" in row.keys() else None
        text = row["answer_text"]
        out[qid].append({
            "engine": engine, "variant": variant, "model": row["model"], "date": row["timestamp"][:10],
            "prompt": prompt, "text": text[:MAX_ANSWER_CHARS] + ("…" if len(text) > MAX_ANSWER_CHARS else ""),
            # Same fields as monitor.js buildAnswers: the app rebuilds rows from them.
            "cited": json.loads(row["cited_urls"] or "[]"), "named": bool(row["mentioned"]),
        })
        if variant == 0 and searches.get((qid, engine)):
            out[qid][-1]["searches"] = searches[(qid, engine)]
    return dict(out)


def build_history(rows: list[sqlite3.Row], latest_answers: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """Older answers (original wording only) per question, marked "older": true,
    so the app can show how an answer changed after a page was published
    (before / after, MONITOR.pieceEffect). Per question and assistant: one
    answer per day, the last HISTORY_CHECKS before the latest one, newest first
    dropped last when the HISTORY_MAX_ROWS cap is hit. The text is cut short;
    only the latest answer is read in full."""
    newest = {(qid, a["engine"]): a["date"] for qid, items in latest_answers.items()
              for a in items if a["variant"] == 0}
    per_day: dict[tuple[str, str, str], sqlite3.Row] = {}
    for row in rows:
        if "variant" in row.keys() and row["variant"]:
            continue
        day = row["timestamp"][:10]
        key = (row["question_id"], row["engine"], day)
        if day < newest.get((row["question_id"], row["engine"]), "") and (
                key not in per_day or row["timestamp"] > per_day[key]["timestamp"]):
            per_day[key] = row
    by_pair: dict[tuple[str, str], list[sqlite3.Row]] = defaultdict(list)
    for (qid, engine, _), row in per_day.items():
        by_pair[(qid, engine)].append(row)
    picked: list[sqlite3.Row] = []
    for items in by_pair.values():
        picked += sorted(items, key=lambda r: r["timestamp"], reverse=True)[:HISTORY_CHECKS]
    picked = sorted(picked, key=lambda r: r["timestamp"], reverse=True)[:HISTORY_MAX_ROWS]
    out: dict[str, list[dict]] = defaultdict(list)
    for row in sorted(picked, key=lambda r: (r["question_id"], r["timestamp"],
                                             ENGINE_ORDER.index(r["engine"]) if r["engine"] in ENGINE_ORDER else 9)):
        text = row["answer_text"]
        out[row["question_id"]].append({
            "engine": row["engine"], "variant": 0, "model": row["model"], "date": row["timestamp"][:10],
            "prompt": row["question_text"] if "question_text" in row.keys() else None,
            "text": text[:HISTORY_ANSWER_CHARS] + ("…" if len(text) > HISTORY_ANSWER_CHARS else ""),
            "cited": json.loads(row["cited_urls"] or "[]"), "named": bool(row["mentioned"]), "older": True,
        })
    return dict(out)


def merge_answers(latest: dict[str, list[dict]], history: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """Latest answers first, then the older ones; the app tells them apart by "older"."""
    out = {qid: list(items) for qid, items in latest.items()}
    for qid, items in history.items():
        out.setdefault(qid, []).extend(items)
    return out


def build_results(latest: dict[tuple[str, str], sqlite3.Row], own_domain: str,
                  brand_aliases: list[str] | None = None, competitors: list[str] | None = None) -> dict[str, dict]:
    results: dict[str, dict] = {}
    question_ids = sorted({qid for qid, _ in latest})
    for qid in question_ids:
        codes = []
        for engine in ENGINE_ORDER:
            row = latest.get((qid, engine))
            if row is None:
                codes.append("n")
                continue
            if not row["mentioned"]:
                codes.append("a")
                continue
            cited_urls = json.loads(row["cited_urls"])
            is_cited = bool(own_domain) and any(own_domain in url for url in cited_urls)
            codes.append(f"{'c' if is_cited else 'm'}{row['position']}")
        comp = None
        if competitors:
            q_rows = [latest[(qid, e)] for e in ENGINE_ORDER if (qid, e) in latest]
            comp = first_competitor(q_rows, brand_aliases or [], competitors)
        results[qid] = {"competitor": comp, "r": " ".join(codes)}
    return results


def _same_site(domain: str, base: str) -> bool:
    return bool(base) and (domain == base or domain.endswith("." + base))


def source_kind(domain: str, own_domain: str = "") -> str:
    """Subdomains count too ("en.wikipedia.org" is an encyclopedia); the brand's site is "own"."""
    if _same_site(domain, own_domain):
        return "own"
    for base, kind in KNOWN_KINDS.items():
        if _same_site(domain, base):
            return kind
    return "portal"


def build_cited_sources(rows: list[sqlite3.Row], own_domain: str = "") -> list[dict]:
    per_domain: dict[str, dict] = defaultdict(lambda: {"cites": 0, "qs": set()})
    for row in rows:
        for url in json.loads(row["cited_urls"]):
            domain = urlparse(url if "//" in url else "//" + url).hostname
            if not domain:
                continue
            per_domain[domain]["cites"] += 1
            per_domain[domain]["qs"].add(row["question_id"])
    own = (own_domain or "").lower().removeprefix("www.")
    sources = []
    for domain, d in per_domain.items():
        kind = source_kind(domain, own)
        sources.append({
            "name": domain, "kind": kind, "cites": d["cites"], "qs": len(d["qs"]),
            # The brand's own site always has the brand on it.
            "present": True if kind == "own" else None, "act": "pages" if kind == "own" else "analyze",
        })
    sources.sort(key=lambda s: -s["cites"])
    return sources


def build_setup(brand: dict, categories: list[dict], questions: list[dict], run_list: list[dict] | None,
                proof: dict | None = None) -> dict:
    """Brand, topics and questions for the app. Custom questions from the run
    list (added on the app's Run page) are appended, and run_list names the ids
    a run asks, so the app shows them switched on. proof is the target's
    proof.json (start date of the work / comparison group split)."""
    known = {q["id"] for q in questions}
    extra = [{"id": q["id"], "text": q["text"], "categories": q["categories"], "key": False, "custom": True}
             for q in run_list or [] if q["id"] not in known]
    setup = {"brand": brand, "categories": categories, "questions": questions + extra}
    if run_list is not None:
        setup["run_list"] = [q["id"] for q in run_list]
    if proof and proof.get("start"):
        setup["proof"] = {"start": proof["start"]}
    return setup


def load_proof(target: Path) -> dict | None:
    """The target's proof.json, or None when there is none."""
    path = Path(target) / "proof.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def build_radar(db_path: Path, data_dir: str) -> dict | None:
    """Question Radar section (monitoring/radar.py), or None when there is
    nothing on the radar yet. A radar problem must not stop the monitoring
    export, so errors only print a warning."""
    from monitoring.radar import export as radar_export

    conn = sqlite3.connect(db_path)
    try:
        section = radar_export(conn, data_dir)
    except Exception as e:  # noqa: BLE001
        print(f"[radar section skipped: {e}]", file=sys.stderr)
        return None
    finally:
        conn.close()
    return section if section["candidates"] or section["topics"] else None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", default=str(ROOT / "monitoring" / "runs.sqlite"))
    ap.add_argument("--out", default=str(ROOT / "monitoring" / "monitoring_export.json"))
    ap.add_argument("--target", help="Folder with brand/competitors/questions.json. Default: the settings' target.")
    ap.add_argument("--crawl-dir", default=str(ROOT / "data"),
                    help="Folder with crawl-<date>.json and site-checks-<date>.json from scripts/audit_crawl.py.")
    args = ap.parse_args()

    db_path = Path(args.db)
    if not db_path.exists():
        print(f"No database at {db_path}. Run monitoring/run.py first.", file=sys.stderr)
        return 1

    target = ROOT / (args.target or target_from_settings())

    def load(name: str):
        return json.loads((target / name).read_text(encoding="utf-8"))

    brand = load("brand.json")
    own_domain = brand.get("domain", "")
    brand_aliases = brand.get("aliases", [])
    competitors = load("competitors.json")["names"]

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    # A database the radar created (radar.py collect) may have no runs table yet.
    has_runs = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").fetchone()
    rows = conn.execute("SELECT * FROM runs").fetchall() if has_runs else []
    conn.close()

    radar = build_radar(db_path, args.target or target_from_settings())
    if not rows and not radar:
        print("No rows in the database yet.", file=sys.stderr)
        return 1

    # Status per question comes from the original wording (variant 0) so it
    # stays comparable week to week; randomized variants (monitoring/variants.py)
    # still count toward cited_sources and stay in the database for analysis.
    originals = [r for r in rows if "variant" not in r.keys() or r["variant"] == 0]
    latest = latest_per_question_engine(originals or rows)
    questions = load("questions.json")
    counted = without_about_brand(rows, questions)
    # Settled answers that waited a week still count with their last result (assistant_plan.with_settled).
    for_trend = with_settled(counted, own_domain)
    trend = build_trend(for_trend)
    latest_answers = build_answers(rows)
    export = {
        "_comment": "Exported from monitoring/runs.sqlite by scripts/export_monitoring.py — "
                    "real data, not demo data. 'r' codes: c=cited, m=mentioned, a=absent, n=not run for that engine.",
        "results": build_results(latest, own_domain, brand_aliases, competitors),
        "cited_sources": build_cited_sources(counted, own_domain),
        "trend": [w["rate"] for w in trend],
        "trend_ci": trend,
        "trend_engines": build_trend_engines(for_trend),
        "week_cells": build_week_cells(for_trend),
        "answers": merge_answers(latest_answers, build_history(rows, latest_answers)),
        "competitors": competitors,
        # Brand, topics and questions the results refer to, so the app can
        # show them in own-brand mode (result ids only make sense with these).
        "setup": build_setup(brand, load("categories.json"), questions, load_run_list(target), load_proof(target)),
        "pieces": [],
        "audit_meta": {"date": datetime.date.today().isoformat(), "pages": 0, "posts": 0},
    }
    if radar:
        export["radar"] = radar
    site = load_site_audit(Path(args.crawl_dir), brand.get("short") or brand.get("name", ""))
    if site:
        export["site_audit"], export["audit_meta"] = site
    Path(args.out).write_text(json.dumps(export, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Exported {len(export['results'])} question(s), {len(export['cited_sources'])} source(s) -> {args.out}")
    print("Load this file in the app: Monitor -> Sources -> 'Load monitoring results'.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
