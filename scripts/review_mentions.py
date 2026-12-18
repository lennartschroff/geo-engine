"""Review the brand mentions stored in the monitoring database, with context.

The number "mentioned" is the core figure of a report, and one false alarm
makes it untrustworthy, above all for brand names made of ordinary words. This
script re-runs the detection (monitoring/mention_detection.py, same rules) over
the stored answers and prints every hit with the text around it, so a person
can check them in minutes. No API calls, no network; the exit code is always 0.

    python3 scripts/review_mentions.py                        # the settings' target
    python3 scripts/review_mentions.py --target geo-engine    # targets/geo-engine
    python3 scripts/review_mentions.py --client clients/acme.json
    python3 scripts/review_mentions.py --db other.sqlite

One line per hit: date, assistant, question id, match type (named = the name
appears, cited = an answer also links the brand's domain), and about 80
characters on each side with the match in [[double brackets]].

Near-misses are listed too, so false negatives are visible: an alias that
appears case-insensitively or inside a longer word or a link but that the
detection rejected, and, in answers without a hit, single words of a
multi-word alias.
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "monitoring"))
sys.path.insert(0, str(ROOT / "scripts"))
from mention_detection import _URL, detect_mention  # noqa: E402

CONTEXT = 80
MAX_PER_ANSWER = 3  # lines per answer and kind; the rest is counted
MIN_PARTIAL = 4  # shortest alias word reported as a partial hit


def load_setup(target: str | None, client: str | None, settings_path: Path | None = None) -> dict:
    """Aliases, competitor names and own domain from a target folder or a client file."""
    if client:
        import import_target
        parts = import_target.parse(json.loads(Path(client).read_text(encoding="utf-8")))
        brand = parts["brand"]
        return {"label": brand["name"], "aliases": brand["aliases"], "domain": brand["domain"],
                "competitors": parts["competitors"]}
    if not target:
        settings = json.loads((settings_path or ROOT / "data" / "monitoring_settings.json").read_text(encoding="utf-8"))
        target = settings.get("target") or "data"
    folder = Path(target)
    if not folder.is_dir():
        folder = ROOT / "targets" / target if (ROOT / "targets" / target).is_dir() else ROOT / target
    brand = json.loads((folder / "brand.json").read_text(encoding="utf-8"))
    comp_file = folder / "competitors.json"
    competitors = json.loads(comp_file.read_text(encoding="utf-8")).get("names", []) if comp_file.exists() else []
    return {"label": brand.get("name", folder.name), "aliases": brand["aliases"],
            "domain": brand.get("domain", ""), "competitors": competitors}


def _alias_pattern(alias: str, loose: bool) -> re.Pattern:
    """The alias as it may be written: case-insensitive, punctuation or space between words
    (loose: also none, so "ContosoAI" is found for "Contoso AI")."""
    words = [re.escape(w) for w in re.split(r"[\W_]+", alias) if w]
    return re.compile(("[\\W_]*" if loose else "[\\W_]+").join(words), re.IGNORECASE)


def _in_url(text: str, start: int, end: int) -> bool:
    return any(m.start() <= start and end <= m.end() for m in _URL.finditer(text))


def _snippet(text: str, start: int, end: int) -> str:
    left = text[max(0, start - CONTEXT):start]
    right = text[end:end + CONTEXT]
    s = f"{'…' if start > CONTEXT else ''}{left}[[{text[start:end]}]]{right}{'…' if end + CONTEXT < len(text) else ''}"
    return re.sub(r"\s+", " ", s)


def _occurrences(text: str, aliases: list[str], strict: bool) -> list[tuple[int, int]]:
    """Spans where an alias is written out. strict: as a whole word outside links (what detection accepts).
    Not strict: looser spellings, or inside a longer word or a link, that detection does not accept."""
    accepted = set()
    for alias in aliases:
        for m in _alias_pattern(alias, loose=False).finditer(text):
            whole = not re.match(r"\w", text[m.end():m.end() + 1]) and not re.search(r"\w$", text[:m.start()])
            if whole and not _in_url(text, m.start(), m.end()):
                accepted.add(m.span())
    if strict:
        return sorted(accepted)
    loose = {m.span() for alias in aliases for m in _alias_pattern(alias, loose=True).finditer(text)}
    return sorted(loose - accepted)


def _partials(text: str, aliases: list[str]) -> list[tuple[int, int]]:
    spans = []
    for alias in aliases:
        words = [w for w in re.split(r"[\W_]+", alias) if w]
        if len(words) < 2:
            continue
        for w in words:
            if len(w) >= MIN_PARTIAL:
                spans += [m.span() for m in re.finditer(r"(?<!\w)" + re.escape(w) + r"(?!\w)", text, re.IGNORECASE)
                          if not _in_url(text, *m.span())]
    return sorted(set(spans))


def review(rows: list[sqlite3.Row], setup: dict) -> tuple[list[str], list[str], dict]:
    """Returns (hit lines, near-miss lines, counts)."""
    aliases, domain = setup["aliases"], setup["domain"].lower()
    hits, misses = [], []
    counts = {"answers": len(rows), "hits": 0, "answers_hit": 0, "cited": 0, "near_misses": 0}
    for r in rows:
        text = r["answer_text"] or ""
        result = detect_mention(text, aliases, [])
        urls = json.loads(r["cited_urls"] or "[]")
        label = f"{(r['timestamp'] or '')[:10]}  {r['engine']:<7} {r['question_id']:<8}"
        if result.mentioned:
            counts["answers_hit"] += 1
            kind = "cited" if domain and any(domain in u for u in urls) else "named"
            counts["cited"] += kind == "cited"
            spans = _occurrences(text, aliases, strict=True)
            counts["hits"] += max(len(spans), 1)
            for s in spans[:MAX_PER_ANSWER] or [None]:
                shown = _snippet(text, *s) if s else "(match not located in the original text)"
                hits.append(f"{label} {kind:<5}  {shown}")
            if len(spans) > MAX_PER_ANSWER:
                hits.append(f"{label} …and {len(spans) - MAX_PER_ANSWER} more in this answer")
        else:
            near = [("alias, rejected", s) for s in _occurrences(text, aliases, strict=False)]
            near += [("partial", s) for s in _partials(text, aliases)]
            counts["near_misses"] += len(near)
            for kind, s in near[:MAX_PER_ANSWER]:
                misses.append(f"{label} {kind:<15}  {_snippet(text, *s)}")
    return hits, misses, counts


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", default=str(ROOT / "monitoring" / "runs.sqlite"), help="SQLite file from run.py.")
    ap.add_argument("--target", help="Target folder (name under targets/, or a path). Default: the settings' target.")
    ap.add_argument("--client", help="A target.json saved in the app (for example clients/acme.json).")
    args = ap.parse_args(argv)
    try:
        setup = load_setup(args.target, args.client)
    except (OSError, ValueError, KeyError) as e:
        print(f"Can't read the brand setup: {e}")
        return 0
    if not Path(args.db).exists():
        print(f"No database at {args.db}: nothing to review.")
        return 0
    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    rows = conn.execute("SELECT * FROM runs ORDER BY timestamp, question_id, engine").fetchall()
    hits, misses, c = review(rows, setup)
    print(f"Brand: {setup['label']} · aliases: {', '.join(setup['aliases'])} · domain: {setup['domain'] or '-'}")
    print(f"\nHits ({c['hits']}), match in [[double brackets]]:")
    print("\n".join(hits) or "  none")
    print(f"\nNear-misses the detection rejected ({c['near_misses']}):")
    print("\n".join(misses) or "  none")
    print(f"\nSummary: {c['answers']} answers · {c['answers_hit']} with a hit ({c['cited']} cited, "
          f"{c['answers_hit'] - c['cited']} named only) · {c['hits']} hits · {c['near_misses']} near-misses")
    return 0


if __name__ == "__main__":
    sys.exit(main())
