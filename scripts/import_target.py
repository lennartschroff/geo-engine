"""Unpack a brand setup saved from the app into a monitoring target.

The app's checks page saves target.json ("Save setup for GitHub"): brand,
topics, competitors, questions and the run list in one file. Put it in the
root of your copy of this repository; the scheduled GitHub Action then runs
this script before each check, so the weekly checks ask your questions about
your brand. Nothing is committed: the folder and the settings change only in
the Action's checkout.

    python scripts/import_target.py target.json
    -> targets/<brand-slug>/{brand,categories,competitors,questions,run_list}.json
       and data/monitoring_settings.json pointing at it

Locally the same command writes the same files; commit them if you like.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT))
from site_audit import normalize_website  # noqa: E402

from monitoring.assistant_plan import FILENAME as PLAN_FILE  # noqa: E402
from monitoring.assistant_plan import clean_engines, clean_plan, default_plan  # noqa: E402

FORMAT = "geo-engine-target/1"
COMPANY_TYPES = ("startup", "small", "large", "consumer")


def slug(name: str) -> str:
    """'Müller & Söhne GmbH' -> 'muller-sohne-gmbh'."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")[:40] or "brand"


def _text(value, field: str, limit: int = 300) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} is missing")
    return value.strip()[:limit]


LOGO_RE = re.compile(r"^data:image/(png|jpeg|webp|svg\+xml);base64,")


MD_RE = re.compile(r"^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$")


def _season(value) -> dict | None:
    """A question's season ({occasion, from?, to?}) if it is usable, else None (asked all year)."""
    if not isinstance(value, dict) or not re.fullmatch(r"[a-z][a-z0-9_]*", str(value.get("occasion") or "")):
        return None
    out = {"occasion": value["occasion"]}
    if MD_RE.match(str(value.get("from"))) and MD_RE.match(str(value.get("to"))):
        out.update({"from": value["from"], "to": value["to"]})
    return out


def parse(data: dict) -> dict:
    """Checks a target.json and returns clean parts. Raises ValueError with a
    readable message for anything a run could not use."""
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise ValueError(f"not a GEO Engine setup file (expected format {FORMAT!r})")
    b = data.get("brand") or {}
    name = _text(b.get("name"), "brand.name", 120)
    domain = str(b.get("domain") or "").strip().lower().removeprefix("www.")
    aliases = [a.strip() for a in b.get("aliases") or [] if isinstance(a, str) and a.strip()] or [name]
    brand = {"name": name, "short": str(b.get("short") or name).strip(), "domain": domain, "aliases": aliases}
    website = normalize_website(b.get("website"))
    if website:
        brand["website"] = website  # the weekly run crawls it for free (scripts/site_audit.py)
    if b.get("company_type") in COMPANY_TYPES:
        brand["company_type"] = b["company_type"]
    logo = b.get("logo")
    if isinstance(logo, str) and LOGO_RE.match(logo) and len(logo) <= 420_000:
        brand["logo"] = logo  # from scripts/fetch_logo.py or the app; shown in the sidebar and report

    categories = []
    for i, c in enumerate(data.get("categories") or []):
        cid = _text(c.get("id") if isinstance(c, dict) else None, f"categories[{i}].id", 60)
        label_en = str(c.get("label_en") or cid)
        keywords = [k for k in c.get("keywords") or [] if isinstance(k, str) and k.strip()]
        cat = {"id": cid, "label_en": label_en, "label_de": str(c.get("label_de") or label_en),
               "keywords": keywords or [label_en.lower()]}
        page = str(c.get("page") or "").strip()
        if re.match(r"^https?://", page):
            cat["page"] = page
        own = [x.strip() for x in c.get("competitors") or [] if isinstance(x, str) and x.strip()]
        if own:
            cat["competitors"] = own
        categories.append(cat)
    cat_ids = {c["id"] for c in categories}

    questions, seen = [], set()
    for i, q in enumerate(data.get("questions") or []):
        if not isinstance(q, dict):
            raise ValueError(f"questions[{i}] is not an object")
        qid = _text(q.get("id"), f"questions[{i}].id", 40)
        if qid in seen:
            raise ValueError(f"question id {qid!r} appears twice")
        seen.add(qid)
        cats = [c for c in q.get("categories") or [] if c in cat_ids]
        text = _text(q.get("text"), f"questions[{i}].text", 500)
        item = {"id": qid, "nr": len(questions) + 1, "text": text, "categories": cats,
                "key": q.get("key", True) is not False, "schedule": "weekly"}
        if q.get("about_brand") is True:
            item["about_brand"] = True  # asked about the brand itself: not part of the visibility rate
        if q.get("group") in ("work", "hold"):
            item["group"] = q["group"]  # proof mode: work group or comparison group
        if _season(q.get("season")):
            item["season"] = _season(q["season"])  # asked only inside its window (monitoring/seasons.py)
        engines = clean_engines(q.get("engines"))
        if engines:
            item["engines"] = engines  # only these assistants answer it
        questions.append(item)
    if not questions:
        raise ValueError("no questions")

    run_ids = [qid for qid in data.get("run_list") or [] if qid in seen] or [q["id"] for q in questions if q["key"]]
    # Product competitors are searched for too (monitoring/run.py reads competitors.json only).
    names = {c.strip() for c in data.get("competitors") or [] if isinstance(c, str) and c.strip()}
    names |= {x for cat in categories for x in cat.get("competitors", [])}
    proof = data.get("proof")
    start = proof.get("start") if isinstance(proof, dict) else None
    out = {"brand": brand, "categories": categories, "questions": questions,
           "competitors": sorted(names, key=str.lower), "run_ids": run_ids}
    if isinstance(start, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", start):
        out["proof"] = {"start": start}  # the day the work starts (proof mode)
    plan = clean_plan(data.get("assistants"))
    if not plan and "assistants" not in data:
        plan = default_plan(brand.get("company_type"))  # consumer: Claude once a month, nothing to set
    if plan:
        out["assistants"] = plan  # how often each assistant is asked (monitoring/assistant_plan.py)
    return out


def write(parts: dict, settings_path: Path, repo: str | None, root: Path = ROOT) -> Path:
    tdir = root / "targets" / slug(parts["brand"]["name"])
    tdir.mkdir(parents=True, exist_ok=True)

    def dump(name: str, obj) -> None:
        (tdir / name).write_text(json.dumps(obj, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    dump("brand.json", parts["brand"])
    dump("categories.json", parts["categories"])
    note = "From target.json, saved in the GEO Engine app."
    dump("competitors.json", {"_comment": note, "names": parts["competitors"]})
    dump("questions.json", parts["questions"])
    by_id = {q["id"]: q for q in parts["questions"]}
    run = [{"id": i, "text": by_id[i]["text"], "categories": by_id[i]["categories"],
            **({"season": by_id[i]["season"]} if "season" in by_id[i] else {}),
            **({"engines": by_id[i]["engines"]} if by_id[i].get("engines") else {})} for i in parts["run_ids"]]
    dump("run_list.json", {"_comment": note, "questions": run})
    plan_path = tdir / PLAN_FILE
    if parts.get("assistants"):
        why = "How often each assistant is asked: weekly, monthly (first check of a month) or off."
        dump(PLAN_FILE, {"_comment": why, "plan": parts["assistants"]})
    elif plan_path.exists():
        plan_path.unlink()  # the setup no longer has a plan: everyone answers every week
    if parts.get("proof"):
        why = "Proof mode: the work and comparison groups (group in questions.json) count from this day."
        dump("proof.json", {"_comment": why, "start": parts["proof"]["start"]})

    settings = json.loads(settings_path.read_text(encoding="utf-8"))
    settings["target"] = tdir.relative_to(root).as_posix()
    if repo:
        settings["github_repo"] = repo
    settings_path.write_text(json.dumps(settings, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return tdir


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", help="target.json saved from the app")
    ap.add_argument("--settings", default=str(ROOT / "data" / "monitoring_settings.json"))
    args = ap.parse_args(argv)
    try:
        parts = parse(json.loads(Path(args.file).read_text(encoding="utf-8")))
    except (OSError, json.JSONDecodeError, ValueError) as e:
        print(f"Can't use {args.file}: {e}", file=sys.stderr)
        return 1
    tdir = write(parts, Path(args.settings), os.environ.get("GITHUB_REPOSITORY"))
    print(f"Target: {tdir.relative_to(ROOT)} · {parts['brand']['name']} · {len(parts['run_ids'])} questions per check")
    return 0


if __name__ == "__main__":
    sys.exit(main())
