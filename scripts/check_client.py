"""Check a client file before its first paid run. Offline, free, writes nothing.

    python3 scripts/check_client.py                 # clients/*.json, else target.json
    python3 scripts/check_client.py clients/acme.json target.json

Prints, per file, the hard errors (all at once; the run would fail on them),
warnings (the run works, but the result may mislead), the expected cost of one
weekly run with the assistants enabled in data/monitoring_settings.json, and
the repository secrets that run needs. Exit code 1 only on hard errors.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from monitoring.run import (  # noqa: E402
    ALL_ENGINES,
    API_KEY_ENV,
    DEFAULT_ENGINE_CONFIG,
    detect_language,
    estimate_run_cost,
)
from scripts import import_target  # noqa: E402

MIN_KEY_QUESTIONS = 5
NEAR_DUPLICATE = 0.9
# Country domains that tell the brand's main language. Others (.com, .io) say nothing.
TLD_LANGUAGE = {"de": "de", "at": "de", "ch": "de", "uk": "en", "us": "en", "ie": "en", "au": "en"}


def tld_language(domain: str) -> str | None:
    """'de' or 'en' when the domain's country code tells the main language, else None."""
    tld = domain.rsplit(".", 1)[-1] if "." in domain else ""
    return TLD_LANGUAGE.get(tld)


def hard_errors(data) -> list[str]:
    """Every problem import_target.parse would stop on, not just the first."""
    if not isinstance(data, dict) or data.get("format") != import_target.FORMAT:
        return [f"not a GEO Engine setup file (expected format {import_target.FORMAT!r})"]
    errors: list[str] = []
    brand = data.get("brand")
    if not isinstance((brand or {}).get("name") if isinstance(brand, dict) else None, str) \
            or not brand["name"].strip():
        errors.append("brand.name is missing")
    cats = data.get("categories") or []
    for i, c in enumerate(cats):
        if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not c["id"].strip():
            errors.append(f"categories[{i}].id is missing")
    questions = data.get("questions") or []
    seen: set[str] = set()
    for i, q in enumerate(questions):
        if not isinstance(q, dict):
            errors.append(f"questions[{i}] is not an object")
            continue
        qid = q.get("id")
        if not isinstance(qid, str) or not qid.strip():
            errors.append(f"questions[{i}].id is missing")
        elif qid.strip() in seen:
            errors.append(f"question id {qid.strip()!r} appears twice")
        else:
            seen.add(qid.strip())
        if not isinstance(q.get("text"), str) or not q["text"].strip():
            errors.append(f"questions[{i}].text is missing")
    if not questions:
        errors.append("no questions")
    if not errors:  # anything parse still rejects, so the two can never disagree
        try:
            import_target.parse(data)
        except ValueError as e:
            errors.append(str(e))
    return errors


def _norm(text: str) -> str:
    return re.sub(r"\W+", " ", text.lower()).strip()


def warnings(parts: dict) -> list[str]:
    out: list[str] = []
    brand, questions = parts["brand"], parts["questions"]
    if brand["aliases"] == [brand["name"]]:
        out.append("No brand aliases: answers that use a short or other spelling of the name will count as absent.")
    if not brand["domain"]:
        out.append("No website domain: cited sources can't be told apart from other sites.")
    if not parts["competitors"]:
        out.append("No competitors: the report can't show who is named instead of the brand.")
    run = [q for q in questions if q["id"] in set(parts["run_ids"])]
    if len(run) < MIN_KEY_QUESTIONS:
        out.append(f"Only {len(run)} question(s) in the weekly run (fewer than {MIN_KEY_QUESTIONS}): "
                   "the visibility rate will jump around from week to week.")
    names = {n.lower() for n in brand["aliases"] + [brand["name"], brand["short"]] if n}
    for q in questions:
        if q.get("about_brand"):
            continue  # asking about the brand is the point of these
        hit = next((n for n in sorted(names) if n and n in q["text"].lower()), None)
        if hit:
            out.append(f"Question {q['id']} contains the brand name {hit!r}: it tells the assistant the answer "
                       "and biases the check. Mark it as about the brand or rephrase it.")
    for i, a in enumerate(questions):
        for b in questions[i + 1:]:
            na, nb = _norm(a["text"]), _norm(b["text"])
            if na == nb:
                out.append(f"Questions {a['id']} and {b['id']} have the same text.")
            elif SequenceMatcher(None, na, nb).ratio() >= NEAR_DUPLICATE:
                out.append(f"Questions {a['id']} and {b['id']} are nearly the same: they count twice.")
    main = tld_language(brand["domain"])
    langs = {detect_language(q["text"]) for q in questions}
    if main and main not in langs:
        out.append(f"No question in {'German' if main == 'de' else 'English'}, the main language of "
                   f"{brand['domain']}: customers there ask in it.")
    return out


def cost_and_secrets(parts: dict, settings: dict) -> tuple[float, int, list[str], list[str], list[str]]:
    """(usd, calls, engines, secrets, notes) for one weekly run."""
    cfgs = {e: {**DEFAULT_ENGINE_CONFIG[e], **settings.get("engines", {}).get(e, {})} for e in ALL_ENGINES}
    engines = [e for e in ALL_ENGINES if cfgs[e]["enabled"]]
    v = settings.get("variants", {})
    prompts = len(parts["run_ids"]) * (1 + (v.get("per_question", 0) if v.get("enabled") else 0))
    runs = settings.get("runs_per_question", 1)
    if not engines:
        return 0.0, 0, [], [], ["No assistant is enabled in data/monitoring_settings.json."]
    est, notes = estimate_run_cost(prompts, engines, runs, cfgs)
    return est.total_usd, est.num_calls, engines, [API_KEY_ENV[e] for e in engines], notes


def check_file(path: Path, settings: dict) -> tuple[int, str]:
    """(exit code, report) for one file."""
    lines = [f"== {path}"]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        return 1, "\n".join(lines + [f"ERROR: can't read the file: {e}"])
    errors = hard_errors(data)
    if errors:
        lines += [f"ERROR: {e}" for e in errors]
        lines.append(f"{len(errors)} error(s): the run would fail. Fix them first.")
        return 1, "\n".join(lines)
    parts = import_target.parse(data)
    warns = warnings(parts)
    lines.append(f"Brand: {parts['brand']['name']} · {len(parts['questions'])} questions, "
                 f"{len(parts['run_ids'])} in the weekly run · {len(parts['competitors'])} competitors")
    lines += [f"WARNING: {w}" for w in warns]
    usd, calls, engines, secrets, notes = cost_and_secrets(parts, settings)
    lines.append(f"Expected cost per weekly run: about ${usd:.2f} ({calls} calls; planning estimate, not a bill)")
    lines += [f"  note: {n}" for n in notes]
    if engines:
        lines.append(f"Assistants: {', '.join(engines)}")
        lines.append(f"Secrets needed: {', '.join(secrets)}")
    lines.append("OK: no errors" + (f", {len(warns)} warning(s)" if warns else ""))
    return 0, "\n".join(lines)


def default_files(root: Path = ROOT) -> list[Path]:
    clients = sorted((root / "clients").glob("*.json")) if (root / "clients").is_dir() else []
    return clients or ([root / "target.json"] if (root / "target.json").is_file() else [])


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="*", help="client files (default: clients/*.json, else target.json)")
    ap.add_argument("--settings", default=str(ROOT / "data" / "monitoring_settings.json"))
    args = ap.parse_args(argv)
    files = [Path(f) for f in args.files] or default_files()
    if not files:
        print("No client file found: pass a file, or add clients/*.json or target.json.", file=sys.stderr)
        return 1
    settings = json.loads(Path(args.settings).read_text(encoding="utf-8"))
    status = 0
    for f in files:
        code, report = check_file(f, settings)
        print(report + "\n")
        status = max(status, code)
    return status


if __name__ == "__main__":
    sys.exit(main())
