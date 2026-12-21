"""Suggests starting questions for a new brand, without the app.

Crawls up to 5 pages of the brand's website (free, scripts/audit_crawl.py),
builds the same prompt as the app (questionsPrompt in app/monitor.js), shows
the estimated cost, asks, and makes ONE call with the cheapest model that
works (Gemini Flash-Lite if GEMINI_API_KEY is set, else Claude Sonnet). The
questions then pass the quality check (scripts/question_quality.py); weak ones
are listed with their reasons and left out of questions.json.

    python scripts/suggest_questions.py --target targets/my-brand --dry-run
    python scripts/suggest_questions.py --target targets/my-brand --website https://example.com --offer "wooden toys"

--dry-run makes no call and no crawl: it prints the prompt and the estimate.
The one paid call only happens without --dry-run, after you confirm the cost
(or pass --yes).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))
from question_quality import check_questions  # noqa: E402

from monitoring.cost_estimate import estimate_cost  # noqa: E402
from monitoring.seasons import load_occasions  # noqa: E402

STAGES = ["discover", "compare", "decide"]
LANG_NAMES = {"de": "German", "en": "English", "fr": "French", "es": "Spanish", "it": "Italian", "nl": "Dutch"}
MAX_PAGES = 5
SITE_CHARS = 2000
# One prompt of about 1,500 tokens in, a list of 20 questions (about 2,500 tokens) out.
EST_INPUT_TOKENS = 1500
EST_OUTPUT_TOKENS = 2500


def _text(x, n: int = 300) -> str:
    return x.strip()[:n] if isinstance(x, str) else ""


def site_digest(pages: list[dict], cap: int = SITE_CHARS) -> str:
    """Mirror of siteDigest in app/monitor.js: title, headings and first lines per page."""
    out = ""
    for p in pages:
        if not p or p.get("error"):
            continue
        heads = [_text(h, 100) for h in (p.get("h1") or []) + (p.get("h2") or [])]
        heads = [h for h in heads if h][:6]
        lead = _text(re.sub(r"\s+", " ", p.get("text") or ""), 200)
        line = "- " + ": ".join(x for x in (_text(p.get("title"), 100), " | ".join(heads), lead) if x) + "\n"
        if len(out) + len(line) > cap:
            out += line[: max(0, cap - len(out))]
            break
        out += line
    return out.strip()


def questions_prompt(company: dict, persona: dict, topics: list[str], competitors: list[str],
                     site: str = "", occasions: list[dict] | None = None) -> str:
    """Mirror of questionsPrompt in app/monitor.js (change both together)."""
    where = f" in {company['where']}" if company.get("where") else ""
    site = site[:SITE_CHARS]
    occ = [o for o in (occasions or []) if o.get("label")]
    who = f" ({persona['who']})" if persona.get("who") else ""
    lines = [
        "A company wants to see how AI assistants like ChatGPT talk about it.",
        f"Company: {company['name']}" + (f" ({company['website']})" if company.get("website") else "")
        + f". It offers: {company['offer']}{where}.",
        "Its topics: " + ("; ".join(topics) or company["offer"]) + ".",
        "What its website says (page: headings: first lines). Use it to see what the company really offers, "
        "and which words its customers meet:\n" + site if site else "",
        "People who ask about it (id: who, language):",
        f"- {persona['id']}: {persona['name']}{who}, writes in {LANG_NAMES.get(persona['lang'], persona['lang'])}",
        f"Known competitors: {', '.join(competitors)}." if competitors else "",
        "Write 4 to 6 questions per person that they would type into ChatGPT when looking for such a provider or "
        "information. Write each question in that person's language, the way a native speaker would really ask: "
        "short, natural, grammatically correct, 5 to 25 words. Ask about their need or the kind of product or "
        "service, never copy the company description above into the question. "
        f"Do not name {company['name']} in them.",
        "The buyer is not always the user: parents buy for children, a manager buys for a team. Where that applies, "
        'ask from the buyer\'s view ("what is a good gift for my 5-year-old", not "what do children like").',
        'Cover the buying stages, with at least one question per stage for each person: "discover" (they have a '
        'problem or a wish and look for ideas), "compare" (they weigh options, or look for alternatives to a known '
        'competitor), "decide" (price, trust, fit, what to check before buying).',
        "Prefer questions whose natural answer is a recommendation of providers or products. A question that no "
        "answer names any company for shows nothing, so avoid pure definitions and how-to questions. Easy \"who is "
        'the best provider of ..." questions are answered with the market leader anyway: at most one per person. '
        "Add a concrete problem or use case, and a question with a constraint that matters to them (budget, "
        "company size, industry, region, language).",
        "Seasonal occasions: add 2 to 4 questions in total for those of the following that fit the offer, and set "
        '"season" to the id. Skip occasions that do not fit.\n' + "\n".join(f"- {o['id']}: {o['label']}" for o in occ)
        if occ else "",
        "Reply with JSON only, no other text, in this shape:",
        '{"questions":[{"text":"...","persona":"p1","topic":"...","stage":"discover|compare|decide"'
        + (',"season":"<occasion id, only for seasonal questions>"' if occ else "") + "}]}",
        '"persona" is the person\'s id, "topic" one of the topics above.',
    ]
    return "\n".join(x for x in lines if x)


def occasions_for(occasions: list[dict], company_type: str | None, lang: str = "en") -> list[dict]:
    """Mirror of occasionsFor in app/monitor.js: {id, label} of the occasions that can fit this kind of
    company (private buyers: consumer ones; every other type: business ones)."""
    fit = "consumer" if company_type == "consumer" else "b2b"
    return [{"id": o["id"], "label": (o.get("label") or {}).get(lang) or (o.get("label") or {}).get("en") or o["id"]}
            for o in occasions if fit in (o.get("fits") or [])]


def parse_questions(text: str) -> list[dict] | None:
    """Mirror of parseQuestions in app/monitor.js (single persona)."""
    a, b = text.find("{"), text.rfind("}")
    try:
        data = json.loads(text[a:b + 1]) if a != -1 and b > a else None
    except ValueError:
        return None
    seen: set[str] = set()
    out = []
    for x in (data or {}).get("questions", []) if isinstance(data, dict) else []:
        if not isinstance(x, dict):
            continue
        t = _text(x.get("text"))
        key = re.sub(r"\W+", " ", t.lower()).strip()
        if len(t) < 8 or key in seen:
            continue
        seen.add(key)
        q = {"text": t, "topic": _text(x.get("topic"), 60)}
        stage = _text(x.get("stage"), 12).lower()
        if stage in STAGES:
            q["stage"] = stage
        if _text(x.get("season"), 40):
            q["season"] = _text(x.get("season"), 40)
        out.append(q)
    return out[:25] or None


def crawl_pages(base: str, limit: int = MAX_PAGES) -> list[dict]:
    """Up to `limit` pages of the site (free; reuses scripts/audit_crawl.py)."""
    import audit_crawl as ac
    base = base.rstrip("/")
    try:
        urls = ac.urls_from_sitemaps(base, ["/sitemap.xml"])
    except Exception:  # noqa: BLE001  no sitemap: fall back to the home page's links
        urls = []
    if not urls:
        urls = ac.discover_urls_via_links(base)
    home = base + "/"
    urls = [home] + [u for u in urls if u != home]
    return [ac.inspect_page(u) for u in urls[:limit]]


def pick_engine(env: dict | None = None) -> str | None:
    """The cheapest engine whose key is set: Gemini Flash-Lite, else Claude Sonnet."""
    env = os.environ if env is None else env
    if env.get("GEMINI_API_KEY"):
        return "gemini"
    if env.get("ANTHROPIC_API_KEY"):
        return "claude"
    return None


def estimate_usd(engine: str) -> float:
    return estimate_cost(1, [engine], 1, input_tokens=EST_INPUT_TOKENS, output_tokens=EST_OUTPUT_TOKENS,
                         searches_per_call=0).total_usd


def call_engine(prompt: str, engine: str) -> str:
    """The one paid call, through the monitoring engine code."""
    from monitoring import run
    cfg = {**run.DEFAULT_ENGINE_CONFIG[engine], "max_searches": 0, "grounding": False, "max_tokens": 4000}
    fn = run.call_gemini if engine == "gemini" else run.call_claude
    return fn(prompt, cfg)["answer_text"]


def read_json(path: Path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def load_target(target: Path, args: argparse.Namespace) -> tuple[dict, list[str], list[str], list[str]]:
    brand = read_json(target / "brand.json", {})
    cats = read_json(target / "categories.json", [])
    comps = read_json(target / "competitors.json", {}).get("names", [])
    labels = [c.get("label_en") or c.get("label_de") or "" for c in cats]
    labels = [x for x in labels if x]
    offer = args.offer or "; ".join(labels)
    company = {"name": brand.get("name") or target.name, "website": args.website or brand.get("website", ""),
               "offer": offer, "where": args.where or brand.get("city", "")}
    names = [brand.get("name", ""), brand.get("short", "")] + list(brand.get("aliases", []))
    return company, labels, comps, [n for n in names if n]


def next_id(questions: list[dict]) -> int:
    return max([int(q["id"][1:]) for q in questions] + [0]) + 1


def main(argv: list[str] | None = None, engine_call=call_engine, crawl=crawl_pages) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target", required=True, help="Folder with brand.json, categories.json, competitors.json")
    ap.add_argument("--website", help="Site to read (up to 5 pages). Default: brand.json's website")
    ap.add_argument("--offer", help="What the company offers, in a few words. Default: the category labels")
    ap.add_argument("--where", default="", help="Where it offers it")
    ap.add_argument("--lang", default="en", help="Language of the questions (ISO 639-1), default en")
    ap.add_argument("--persona", default="Customers", help="Who asks, default 'Customers'")
    ap.add_argument("--dry-run", action="store_true", help="No crawl, no call: print the prompt and the estimate")
    ap.add_argument("--yes", action="store_true", help="Skip the cost confirmation")
    ap.add_argument("--out", help="Output file. Default: <target>/questions.json")
    args = ap.parse_args(argv)

    target = Path(args.target)
    if not (target / "brand.json").exists():
        print(f"No brand.json in {target}.", file=sys.stderr)
        return 1
    company, topics, comps, brand_names = load_target(target, args)
    brand_type = read_json(target / "brand.json", {}).get("company_type")
    if not company["offer"]:
        print("Say what the company offers: --offer \"...\" (or add categories.json).", file=sys.stderr)
        return 1

    site = ""
    if company["website"] and not args.dry_run:
        print(f"Reading up to {MAX_PAGES} pages of {company['website']} (free) ...")
        site = site_digest(crawl(company["website"]))
    persona = {"id": "p1", "name": args.persona, "lang": args.lang}
    all_occasions = load_occasions()
    occasions = occasions_for(all_occasions, brand_type, "en")
    prompt = questions_prompt(company, persona, topics, comps, site, occasions)

    engine = pick_engine() or "gemini"
    usd = estimate_usd(engine)
    print(f"Estimated cost of one call with {engine}: about ${usd:.4f}"
          + (" (free tier, if your key is on it)" if engine == "gemini" else ""))
    if args.dry_run:
        print("--dry-run: no crawl and no call. The prompt would be:\n")
        print(prompt)
        return 0
    if pick_engine() is None:
        print("Set GEMINI_API_KEY or ANTHROPIC_API_KEY in .env first.", file=sys.stderr)
        return 1
    if not args.yes and input("Make this one call? [y/N] ").strip().lower() not in ("y", "yes"):
        print("Cancelled; nothing was called.")
        return 0

    questions = parse_questions(engine_call(prompt, engine))
    if not questions:
        print("The assistant's answer had no usable questions.", file=sys.stderr)
        return 1
    ctx = {"brand_names": brand_names, "description": company["offer"], "topics": topics}
    checked = check_questions([{**q, "lang": args.lang} for q in questions], ctx)
    good = [q for q in checked if not q["issues"]]
    for q in checked:
        if q["issues"]:
            print(f"Left out ({', '.join(q['issues'])}): {q['text']}")
    out = Path(args.out) if args.out else target / "questions.json"
    cat_ids = {(c.get("label_en") or c.get("label_de")): c["id"] for c in read_json(target / "categories.json", [])}
    old = read_json(out, [])
    n = next_id(old)
    known_seasons = {o["id"] for o in occasions}
    for q in good:
        cat = cat_ids.get(q["topic"]) or next(iter(cat_ids.values()), "general")
        item = {"id": f"q{n}", "nr": n, "text": q["text"], "categories": [cat], "key": False, "schedule": "manual"}
        if q.get("season") in known_seasons:
            item["season"] = {"occasion": q["season"]}  # asked only inside its window (monitoring/seasons.py)
        old.append(item)
        n += 1
    out.write_text(json.dumps(old, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Wrote {len(good)} question(s) to {out} ({len(checked) - len(good)} left out).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
