"""Seasonal questions: some questions are only asked at certain times of year.

A question may carry ``season: {"occasion": "christmas", "from": "10-15", "to": "12-24"}``
(month-day, inclusive; a window may wrap the year end). ``from`` and ``to`` may be
left out: the window of the occasion in data/occasions.json is used then (for
Easter it is computed from the Easter date). A question without ``season`` is
asked all year.

Pure date arithmetic, no network. app/core.js mirrors it (easter, seasonWindow,
inSeason); change both sides together.
"""
from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OCCASIONS_PATH = ROOT / "data" / "occasions.json"


def easter(year: int) -> date:
    """Easter Sunday (Gregorian calendar, anonymous Gregorian algorithm)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    ell = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * ell) // 451
    month, day = divmod(h + ell - 7 * m + 114, 31)
    return date(year, month, day + 1)


def load_occasions(path: Path | None = None) -> list[dict]:
    return json.loads((path or OCCASIONS_PATH).read_text(encoding="utf-8"))


def _md(value: str, year: int) -> date:
    month, day = value.split("-")
    return date(year, int(month), int(day))


def windows(season: dict, year: int, occasions: list[dict]) -> list[tuple[date, date]]:
    """Asking windows of `season` that touch calendar year `year` (a wrapping window
    gives two pieces: Jan 1 to its end, and its start to Dec 31)."""
    occ = next((o for o in occasions if o["id"] == season.get("occasion")), None)
    if "from" in season and "to" in season:
        start, end = season["from"], season["to"]
    elif occ and "easter_offset" in occ:
        e = easter(year)
        return [(e + timedelta(days=occ["easter_offset"]["from"]), e + timedelta(days=occ["easter_offset"]["to"]))]
    elif occ and "from" in occ:
        start, end = occ["from"], occ["to"]
    else:
        raise ValueError(f"season {season!r}: unknown occasion and no 'from'/'to'")
    s, e = _md(start, year), _md(end, year)
    if s <= e:
        return [(s, e)]
    return [(date(year, 1, 1), e), (s, date(year, 12, 31))]


def in_season(question: dict, today: date, occasions: list[dict]) -> bool:
    """True when the question has no season or `today` is inside its window."""
    season = question.get("season")
    if not season:
        return True
    return any(s <= today <= e for s, e in windows(season, today.year, occasions))


def next_start(season: dict, today: date, occasions: list[dict]) -> date:
    """First day on or after `today` the window is open (today itself if open now)."""
    for year in (today.year, today.year + 1):
        for s, e in windows(season, year, occasions):
            if e >= today:
                return max(s, today)
    raise ValueError(f"season {season!r} never opens")


def filter_in_season(questions: list[dict], today: date, occasions: list[dict] | None = None) -> list[dict]:
    occasions = load_occasions() if occasions is None else occasions
    return [q for q in questions if in_season(q, today, occasions)]


def changes(questions: list[dict], today: date, occasions: list[dict] | None = None,
            days: int = 7) -> tuple[list[dict], list[dict]]:
    """Seasonal questions that started or paused in the last `days` days: (started, paused)."""
    occasions = load_occasions() if occasions is None else occasions
    before = today - timedelta(days=days)
    started, paused = [], []
    for q in questions:
        if not q.get("season"):
            continue
        was, now = in_season(q, before, occasions), in_season(q, today, occasions)
        if now and not was:
            started.append(q)
        elif was and not now:
            paused.append(q)
    return started, paused
