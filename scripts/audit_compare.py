"""Compare two website audits: what got better, worse or stayed the same.

Python mirror of compareAudits in app/core.js (same tolerance, same result;
shared test cases in tests/fixtures/audit_compare_cases.json). An audit is
{"pages": [{path, en, de, score, missing}], "findings": [{id, priority, en, de}]}.

Used by scripts/audit_crawl.py --compare baseline.json.
"""
from __future__ import annotations

import math

# Changes of up to this many points (score or rule share) count as noise.
TOLERANCE = 3
RULES = ["def", "nums", "qh", "faq", "words", "h1", "case"]
RULE_NAMES = {
    "def": "answer up front", "nums": "figures", "qh": "question headings", "faq": "FAQ schema",
    "words": "depth", "h1": "H1 with brand", "case": "case study",
}


def _round(x: float) -> int:
    """Round half up, like JavaScript's Math.round (Python's round() rounds half to even)."""
    return math.floor(x + 0.5)


def _verdict(delta: int, tol: int) -> str:
    return "same" if abs(delta) <= tol else "better" if delta > 0 else "worse"


def _change(before: int, after: int, tol: int) -> dict:
    return {"before": before, "after": after, "delta": after - before, "verdict": _verdict(after - before, tol)}


def _average(pages: list[dict]) -> int:
    return _round(sum(p["score"] for p in pages) / len(pages)) if pages else 0


def _share(pages: list[dict], rule: str) -> int:
    if not pages:
        return 0
    return _round(100 * sum(rule not in p.get("missing", []) for p in pages) / len(pages))


def _slim(p: dict) -> dict:
    return {"path": p["path"], "en": p["en"], "de": p["de"], "score": p["score"]}


def _brief(f: dict) -> dict:
    return {"id": f["id"], "en": f["en"], "de": f["de"]}


def compare_audits(before: dict | None, after: dict | None, tolerance: int = TOLERANCE) -> dict:
    before, after = before or {}, after or {}
    bp, ap = before.get("pages", []), after.get("pages", [])
    bf, af = before.get("findings", []), after.get("findings", [])
    by_path = {p["path"]: p for p in bp}
    now_paths = {p["path"] for p in ap}
    pages = [{"path": p["path"], "en": p["en"], "de": p["de"],
              **_change(by_path[p["path"]]["score"], p["score"], tolerance)}
             for p in ap if p["path"] in by_path]
    pages.sort(key=lambda x: (x["delta"], x["path"]))
    before_critical = {f["id"] for f in bf if f["priority"] == "high"}
    after_critical = {f["id"] for f in af if f["priority"] == "high"}
    return {
        "tolerance": tolerance,
        "overall": _change(_average(bp), _average(ap), tolerance),
        "pages": pages,
        "added": [_slim(p) for p in ap if p["path"] not in by_path],
        "removed": [_slim(p) for p in bp if p["path"] not in now_paths],
        "rules": [{"rule": r, **_change(_share(bp, r), _share(ap, r), tolerance)} for r in RULES],
        "newCritical": [_brief(f) for f in af if f["priority"] == "high" and f["id"] not in before_critical],
        "resolvedCritical": [_brief(f) for f in bf if f["priority"] == "high" and f["id"] not in after_critical],
    }


def comparison_text(result: dict) -> str:
    """The comparison as plain text for the terminal."""
    sign = {"better": "+", "worse": "-", "same": "="}
    o = result["overall"]
    lines = [f"Overall score: {o['before']} -> {o['after']} ({o['delta']:+d}, {o['verdict']}); "
             f"changes of up to {result['tolerance']} points count as no clear change", "",
             "Pages in both audits:"]
    lines += [f"  {sign[p['verdict']]} {p['path']}: {p['before']} -> {p['after']} ({p['delta']:+d})"
              for p in result["pages"]] or ["  none"]
    if result["added"]:
        lines += ["", "New pages:"] + [f"  + {p['path']}: {p['score']}" for p in result["added"]]
    if result["removed"]:
        lines += ["", "Pages no longer found:"] + [f"  - {p['path']}: was {p['score']}" for p in result["removed"]]
    lines += ["", "Share of pages meeting each rule:"]
    lines += [f"  {sign[r['verdict']]} {RULE_NAMES[r['rule']]}: {r['before']}% -> {r['after']}% ({r['delta']:+d})"
              for r in result["rules"]]
    if result["newCritical"]:
        lines += ["", "New critical findings:"] + [f"  ! {f['en'][0]}" for f in result["newCritical"]]
    if result["resolvedCritical"]:
        lines += ["", "Critical findings gone:"] + [f"  ok {f['en'][0]}" for f in result["resolvedCritical"]]
    return "\n".join(lines) + "\n"
