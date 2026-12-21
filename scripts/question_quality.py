"""Quality check for suggested questions: the Python mirror of
`questionIssues` / `checkQuestions` in app/monitor.js. Change both together.

Reasons a question is flagged:
  brand       names the company
  short       fewer than 5 words
  long        more than 25 words
  duplicate   nearly the same as an earlier question (word overlap >= 80 %)
  copied      6 or more words in a row from the company description
  topic-case  German only (nouns are capitalised): a topic label pasted in lower case
              in the middle of the sentence
"""
from __future__ import annotations

import re
import unicodedata

MIN_WORDS = 5
MAX_WORDS = 25
COPY_WORDS = 6
DUPLICATE_OVERLAP = 0.8


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", str(text or "").lower())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def words(text: str) -> list[str]:
    return [w for w in re.sub(r"[\W]+", " ", _fold(text)).split() if w]


def question_issues(text: str, ctx: dict | None = None, earlier: list[str] | None = None,
                    lang: str = "") -> list[str]:
    """Reasons `text` is a weak starting question; empty list = fine.
    ctx: {"brand_names": [...], "description": str, "topics": [label, ...]}."""
    ctx = ctx or {}
    reasons: list[str] = []
    w = words(text)
    norm = " " + " ".join(w) + " "
    for name in ctx.get("brand_names", []):
        k = " ".join(words(name))
        if len(k) >= 3 and f" {k} " in norm:
            reasons.append("brand")
            break
    if len(w) < MIN_WORDS:
        reasons.append("short")
    if len(w) > MAX_WORDS:
        reasons.append("long")
    mine = set(w)
    for e in earlier or []:
        theirs = set(words(e))
        union = len(mine | theirs)
        if union and len(mine & theirs) / union >= DUPLICATE_OVERLAP:
            reasons.append("duplicate")
            break
    desc = " " + " ".join(words(ctx.get("description", ""))) + " "
    for i in range(len(w) - COPY_WORDS + 1):
        if " " + " ".join(w[i:i + COPY_WORDS]) + " " in desc:
            reasons.append("copied")
            break
    for t in ctx.get("topics", []) if lang == "de" else []:
        label = str(t.get("label", "") if isinstance(t, dict) else t).strip()
        lower = label.lower()
        if len(label) >= 4 and label != lower and lower in text and label not in text:
            reasons.append("topic-case")
            break
    return reasons


def check_questions(questions: list[dict], ctx: dict | None = None) -> list[dict]:
    """Every question with an `issues` list (empty = fine), same order."""
    kept: list[str] = []
    out = []
    for q in questions:
        issues = question_issues(q["text"], ctx, kept, q.get("lang", ""))
        if "duplicate" not in issues:
            kept.append(q["text"])
        out.append({**q, "issues": issues})
    return out
