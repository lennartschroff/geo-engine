"""Create a client file with starter questions. Offline, free, no assistant calls.

    python3 scripts/new_client.py --name "Contoso AI" --website contoso.example \\
        --alias "Contoso" --competitor "Fabrikam" --topic "AI agents" --topic "RAG"

Writes clients/<slug>.json (format import_target.FORMAT, the same file the app's
"Save setup for GitHub" makes), then runs the checks of scripts/check_client.py
on it and prints the result: errors, warnings and the expected cost per run.

About 15 key questions come from the templates in scripts/generate_questions.py
(use case, alternative, constraint, cost); none contains the brand name. The
language follows the website's country code (de, at, ch -> German) unless --lang
is given. Whatever you don't pass stays "[placeholder]": fill it in before the
first paid run. The questions are templated starters; rewrite them to match how
the client's customers ask.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from scripts import check_client, import_target  # noqa: E402
from scripts.generate_questions import starter_questions  # noqa: E402
from scripts.site_audit import normalize_website  # noqa: E402

PLACEHOLDER = "[placeholder]"
QUESTION_COUNT = 15


def _dashed(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")


def client_slug(name: str) -> str:
    """'Contoso AI' -> 'contoso-ai' (lower-case letters, digits, dashes); '' if nothing is left."""
    return _dashed(name)[:40].strip("-")


def build(name: str, website: str, aliases: list[str], competitors: list[str],
          topics: list[str], lang: str | None) -> dict:
    """The client file as a dict. Raises ValueError for input it can't use."""
    name = name.strip()
    if not client_slug(name):
        raise ValueError("--name needs at least one letter or digit")
    url = normalize_website(website)
    if not url:
        raise ValueError("--website must be a domain or an http(s) address, e.g. contoso.example")
    domain = (urlsplit(url).hostname or "").lower().removeprefix("www.")
    lang = lang or check_client.tld_language(domain) or "en"
    cats = []
    for t in [t.strip() for t in topics if t.strip()] or [PLACEHOLDER]:
        cats.append({"id": _dashed(t) or "topic", "label_en": t, "label_de": t, "keywords": [t.lower()]})
    names = {n.strip().lower() for n in [name, *aliases] if n.strip()}
    drafts = starter_questions(cats, lang, QUESTION_COUNT * 2)
    drafts = [q for q in drafts if not any(n in q["text"].lower() for n in names)][:QUESTION_COUNT]
    questions = [{"id": f"q{i}", "text": q["text"], "categories": q["categories"], "key": True}
                 for i, q in enumerate(drafts, 1)]
    return {
        "format": import_target.FORMAT,
        "brand": {"name": name, "short": name, "domain": domain, "website": url,
                  "aliases": [a.strip() for a in aliases if a.strip()] or [name]},
        "categories": cats,
        "competitors": [c.strip() for c in competitors if c.strip()],
        "questions": questions,
        "run_list": [q["id"] for q in questions],
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", required=True, help="brand name")
    ap.add_argument("--website", required=True, help="domain or address, e.g. contoso.example")
    ap.add_argument("--alias", action="append", default=[], help="other spelling of the name (repeat)")
    ap.add_argument("--competitor", action="append", default=[], help="competitor name (repeat)")
    ap.add_argument("--topic", action="append", default=[], help="what the brand is asked about (repeat)")
    ap.add_argument("--lang", choices=["en", "de", "both"], help="question language (default: from the country code)")
    ap.add_argument("--out", help="default: clients/<slug>.json")
    ap.add_argument("--force", action="store_true", help="overwrite an existing file")
    ap.add_argument("--settings", default=str(ROOT / "data" / "monitoring_settings.json"))
    args = ap.parse_args(argv)
    try:
        data = build(args.name, args.website, args.alias, args.competitor, args.topic, args.lang)
    except ValueError as e:
        print(f"Can't create the file: {e}", file=sys.stderr)
        return 1
    out = Path(args.out) if args.out else ROOT / "clients" / f"{client_slug(args.name)}.json"
    if out.exists() and not args.force:
        print(f"{out} exists already. Use --force to overwrite it.", file=sys.stderr)
        return 1
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Wrote {out}: {len(data['questions'])} starter questions.")
    if not args.topic:
        print(f"Note: no --topic given, so the questions use {PLACEHOLDER!r}. Replace it with a real topic.")
    if not args.competitor:
        print("Note: no --competitor given; add some so the report can show who is named instead.")
    print()
    code, report = check_client.check_file(out, json.loads(Path(args.settings).read_text(encoding="utf-8")))
    print(report)
    return code


if __name__ == "__main__":
    sys.exit(main())
