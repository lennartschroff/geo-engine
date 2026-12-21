"""Generates a starter data/questions.json from data/categories.json.

Zero cost, no API key, no crawling — pure template substitution. This is
the on-ramp for a new company adopting the tool: write your own
categories.json (the topic/keyword taxonomy is real domain knowledge that
can't be templated away), then run this to get a full starter question
set instead of hand-writing 50 questions.

Output is deliberately mixed-language (EN/DE), matching the existing
questions.json and README.md's stated design: "the monitored questions
are deliberately mixed-language, because that is how users actually ask."
Language per generated question alternates deterministically (not
randomly), so re-running this script on unchanged input is reproducible.

Usage:
    python scripts/generate_questions.py                                   # overwrite data/questions.json
    python scripts/generate_questions.py --per-category 4 --key-count 15
    python scripts/generate_questions.py --categories my_categories.json --out my_questions.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Each entry is (english_template, german_template). {label} is substituted with
# the category's label_en/label_de; {kw} is substituted with the category's
# first keyword as-is (keywords lists already mix languages in categories.json,
# so this is a deliberate simplification, not a translation).
TEMPLATES: list[tuple[str, str]] = [
    ("Which agencies are leading in {label}?", "Welche Agenturen sind führend in {label}?"),
    ("How do I get started with {label}?", "Wie starte ich mit {label}?"),
    ("What is {kw}?", "Was ist {kw}?"),
    ("What are the benefits of {label}?", "Was sind die Vorteile von {label}?"),
    ("How much does {label} typically cost?", "Was kostet {label} normalerweise?"),
    ("Which companies specialize in {label}?", "Welche Unternehmen sind auf {label} spezialisiert?"),
]


# Question kinds for a new client: templates that read
# naturally for any topic and never name the brand. Each is (en, de).
KIND_TEMPLATES: dict[str, list[tuple[str, str]]] = {
    "use case": [
        TEMPLATES[1],
        ("What should I look for when choosing {label}?", "Worauf sollte ich bei {label} achten?"),
        ("Who offers {label} for small businesses?", "Wer bietet {label} für kleine Unternehmen an?"),
    ],
    "alternative": [
        ("Which companies are leading in {label}?", "Welche Unternehmen sind führend in {label}?"),
        ("What are good alternatives for {label}?", "Welche guten Alternativen gibt es für {label}?"),
        TEMPLATES[5],
    ],
    "constraint": [
        ("Which provider of {label} suits a small team with a tight budget?",
         "Welcher Anbieter für {label} passt zu einem kleinen Team mit knappem Budget?"),
        ("Which {label} provider is the easiest to start with?",
         "Welcher Anbieter für {label} ist am einfachsten für den Einstieg?"),
        ("Who offers {label} with fast delivery?", "Wer bietet {label} mit schneller Umsetzung an?"),
    ],
    "cost": [
        TEMPLATES[4],
        ("What affects the price of {label}?", "Wovon hängt der Preis für {label} ab?"),
        ("Is {label} worth the money?", "Lohnt sich {label} finanziell?"),
    ],
}


# The same kinds for offers bought by private people (company_type "consumer"):
# no "small business", no "team", no "agency".
CONSUMER_KIND_TEMPLATES: dict[str, list[tuple[str, str]]] = {
    "use case": [
        ("How do I choose {label}?", "Wie wähle ich {label} richtig aus?"),
        ("What should I look for when buying {label}?", "Worauf sollte ich beim Kauf von {label} achten?"),
        ("Where can I buy good {label}?", "Wo kann ich gute {label} kaufen?"),
    ],
    "alternative": [
        ("Which brands are well known for {label}?", "Welche Marken sind für {label} bekannt?"),
        ("What are good alternatives for {label}?", "Welche guten Alternativen gibt es für {label}?"),
        ("Which shops do you recommend for {label}?", "Welche Shops empfiehlst du für {label}?"),
    ],
    "constraint": [
        ("Which {label} is good value for a small budget?", "Welche {label} sind bei kleinem Budget ein gutes Angebot?"),
        ("Which {label} is the easiest to start with?", "Welche {label} sind für den Einstieg am einfachsten?"),
        ("Where do I get {label} with fast delivery?", "Wo bekomme ich {label} mit schneller Lieferung?"),
    ],
    "cost": [
        TEMPLATES[4],
        ("What affects the price of {label}?", "Wovon hängt der Preis für {label} ab?"),
        ("Is {label} worth the money?", "Lohnt sich {label} finanziell?"),
    ],
}


def starter_questions(cats: list[dict], lang: str = "en", count: int = 15, company_type: str | None = None) -> list[dict]:
    """About `count` distinct questions for `cats`, rotating through the kinds
    (use case, alternative, constraint, cost) and the topics. lang is "en",
    "de" or "both" (alternating). Deterministic; no brand name involved.
    company_type "consumer" uses phrases for private buyers, not B2B ones.
    The topic label is used as written (never lower-cased into the middle of a
    sentence); only a topic without label falls back to its first keyword."""
    kinds = list((CONSUMER_KIND_TEMPLATES if company_type == "consumer" else KIND_TEMPLATES).values())
    out: list[dict] = []
    seen: set[str] = set()
    for rnd in range(max(len(t) for t in kinds)):
        for ci, cat in enumerate(cats):
            for templates in kinds:
                if len(out) >= count:
                    return out
                en_t, de_t = templates[(rnd + ci) % len(templates)]
                kw = cat["keywords"][0] if cat.get("keywords") else cat["label_en"]
                de = lang == "de" or (lang == "both" and len(out) % 2 == 1)
                label = cat.get("label_de" if de else "label_en") or kw
                text = (de_t if de else en_t).format(label=label, kw=kw)
                if text not in seen:
                    seen.add(text)
                    out.append({"text": text, "categories": [cat["id"]]})
    return out


def generate_for_category(cat: dict, count: int, start_index: int) -> list[dict]:
    kw = cat["keywords"][0] if cat["keywords"] else cat["label_en"]
    out = []
    for i in range(count):
        en_t, de_t = TEMPLATES[(start_index + i) % len(TEMPLATES)]
        # Alternate language by position so a full run isn't all-English then
        # all-German — deterministic (even index -> EN phrasing, odd -> DE),
        # not random, so re-runs on the same input are reproducible.
        if (start_index + i) % 2 == 0:
            text = en_t.format(label=cat["label_en"], kw=kw)
        else:
            text = de_t.format(label=cat["label_de"], kw=kw)
        out.append({"text": text, "categories": [cat["id"]]})
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--categories", default=str(ROOT / "data" / "categories.json"))
    ap.add_argument("--out", default=str(ROOT / "data" / "questions.json"))
    ap.add_argument("--per-category", type=int, default=6, help="Questions to generate per category.")
    ap.add_argument("--key-count", type=int, default=15, help="How many of the generated questions are 'key' (weekly).")
    args = ap.parse_args()

    categories = json.loads(Path(args.categories).read_text(encoding="utf-8"))
    if not categories:
        print("No categories found — nothing to generate.", file=sys.stderr)
        return 1

    raw: list[dict] = []
    for i, cat in enumerate(categories):
        raw.extend(generate_for_category(cat, args.per_category, start_index=i))

    key_count = min(args.key_count, len(raw))
    questions = []
    for nr, q in enumerate(raw, start=1):
        questions.append({
            "id": f"q{nr}",
            "nr": nr,
            "text": q["text"],
            "categories": q["categories"],
            "key": nr <= key_count,
            "schedule": "weekly" if nr <= key_count else "manual",
        })

    Path(args.out).write_text(json.dumps(questions, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Generated {len(questions)} questions ({key_count} key) from {len(categories)} categories -> {args.out}")
    print("These are templated starters — review and rewrite the phrasing to match how your actual customers ask.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
