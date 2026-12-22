"""Makes the monitoring results of one brand into a PowerPoint deck (.pptx).

Input is either the export of scripts/export_monitoring.py or the backup file
the app saves (kind "geo-engine-backup"), so checks run in the browser can be
reported too. Brand, logo (brand.logo data URL), questions and competitors come
from the input; numbers come only from the input, and a slide whose data is
missing is left out (the method slide says which).

Native PowerPoint charts, so the numbers can be edited. Arial only, so Google
Slides shows the same. No API calls, no network.

Usage:
    python3 scripts/report_pptx.py --export monitoring/monitoring_export.json --out report.pptx
    python3 scripts/report_pptx.py --backup geo-engine-acme-2026-12-01.json --lang en \\
        --period "December 2026" --by "Your Name" --out report.pptx
"""
# ruff: noqa: E501  (the EN/DE wording tables and chart calls read better on one line)
from __future__ import annotations

import argparse
import base64
import datetime
import io
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.text import MSO_ANCHOR
from pptx.util import Inches, Pt

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from monitoring.mention_detection import detect_mention  # noqa: E402

FONT = "Arial"
ENGINES = [("claude", "Claude"), ("gpt", "ChatGPT"), ("gemini", "Gemini")]
ENGINE_NAME = dict(ENGINES)
INK = RGBColor(0x16, 0x16, 0x16)
MUTED = RGBColor(0x73, 0x73, 0x73)
LINE = RGBColor(0xDD, 0xDD, 0xDD)
SOFT = RGBColor(0xF3, 0xF3, 0xF3)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
# Status colours of the app (--st-cited, --st-mentioned, --st-absent); orange is the accent for "missing".
CITED = RGBColor(0x16, 0x16, 0x16)
NAMED = RGBColor(0xB9, 0xB9, 0xB9)
ABSENT = RGBColor(0xE2, 0x56, 0x1C)
ROWS_PER_SLIDE = 8
MIN_WEEK_ANSWERS = 10  # a weekly rate from fewer answers is called "not clear yet"
MAX_EXCERPT = 700

# Wording follows app/i18n.js where a string exists there (statuses, report todo, since).
TX = {
    "en": {
        "cited": "Cited", "named": "Named", "absent": "Absent", "notrun": "–",
        "kicker": "AI visibility report", "prepared": "Prepared by {name}",
        "summary": "Key numbers", "kn_named": "of answers name the company ({n} of {t})",
        "kn_cited": "answers cite the company's own site with a link", "kn_gaps": "open gaps: key questions no assistant answers with the company",
        "pain_zero": "No assistant names {brand} for \"{q}\"; {rival} is named instead.",
        "pain_zero_nr": "No assistant names {brand} for \"{q}\".",
        "pain_rival": "{rival} is named in {a} answers, {brand} in {b}.",
        "pain_none": "{brand} is named in {n} of {t} answers.",
        "t_vis": "{best} names {brand} most often, {worst} least",
        "t_vis_one": "{one} names {brand} in {p} % of its answers",
        "vis_series": "Answers naming the company (%)",
        "t_trend": "Visibility moved from {a} % to {b} % over {w} weeks",
        "t_trend_clear": "Visibility {dir} from {a} % to {b} %; the ranges do not overlap",
        "t_trend_noise": "Visibility moved from {a} % to {b} %, within normal variation",
        "t_trend_first": "First measurement: there is no trend yet",
        "up": "rose", "down": "fell",
        "trend_first": "First measurement, no trend yet. The next report compares with it.",
        "trend_note": "Share of answers naming the company per week, with the 95% range. A change counts only when the ranges do not overlap. Weeks with fewer than {n} answers: not clear yet.",
        "trend_unclear": "Not clear yet: too few answers in some weeks.",
        "s_rate": "Mention rate (%)", "s_lo": "95% range, low", "s_hi": "95% range, high",
        "t_q": "{n} of {t} key questions get no clear answer for {brand}",
        "t_q_all": "On every key question at least one assistant names {brand}",
        "t_q_more": "Key questions, continued: who is named instead",
        "col_q": "Question", "col_comp": "Named instead",
        "t_comp": "{name} is named more often than {brand}", "t_comp_none": "Competitors named in the answers",
        "t_comp_eq": "{brand} is named as often as {name}",
        "comp_series": "Answers naming the name",
        "t_src": "The assistants read {n} sites where {brand} is not named",
        "t_src_all": "The sites the assistants read most",
        "src_top": "Read most", "src_gap": "Targets: read, but {brand} is missing",
        "col_site": "Website", "col_ans": "Answers", "col_named": "Brand named",
        "t_site": "The website check found {n} things to fix",
        "t_site_one": "The website check found one thing to fix", "fix": "Fix",
        "t_change": "Since the previous check: {g} gained, {l} lost",
        "gained": "Gained", "lost": "Lost", "newsrc": "New sources", "none": "none",
        "ch_row": "{q} ({a})",
        "t_next": "Three steps that close the biggest gaps",
        "todo_zero": "Publish an answer page for \"{q}\". No assistant names {brand} there.",
        "todo_comp": "Compare your pages with {n}'s where it is named instead. Add the facts, figures and examples you lack.",
        "todo_src": "Get {brand} onto {d} (entry, guest article, listing). The assistants read it and name others.",
        "todo_top": "Get {brand} onto {d}. The assistants cite it often.",
        "todo_find": "Fix on the website: {f}",
        "todo_run": "Check again next week to see whether this changed anything.",
        "t_method": "How this was measured, and what it cannot show",
        "m_questions": "Questions: {n} key questions, {t} asked in total",
        "m_assistants": "Assistants: {a}", "m_models": "Models: {m}", "m_dates": "Answered: {d}",
        "m_answers": "Answers: {n} (latest per question and assistant)",
        "m_corr": "A rise after publishing a page is a correlation, not proof. The assistants change over time.",
        "m_vary": "Answers vary between runs and can differ from the consumer apps. A single result is a snapshot; the signal is the trend over several weeks.",
        "m_small": "Not clear yet: {w} (too few answers).",
        "m_skipped": "Left out for missing data: {s}",
        "sk_trend": "trend", "sk_site": "website", "sk_change": "changes", "sk_src": "sources", "sk_comp": "competitors", "sk_logo": "logo",
        "t_app": "Appendix: what {a} answered", "t_app_q": "\"{q}\"", "app_note": "{a}, {d}, quoted as given and shortened",
        "pct": "{v} %",
    },
    "de": {
        "cited": "Zitiert", "named": "Genannt", "absent": "Fehlt", "notrun": "–",
        "kicker": "Bericht zur KI-Sichtbarkeit", "prepared": "Erstellt von {name}",
        "summary": "Die wichtigsten Zahlen", "kn_named": "der Antworten nennen die Firma ({n} von {t})",
        "kn_cited": "Antworten zitieren die eigene Website mit Link", "kn_gaps": "offene Lücken: Kernfragen, bei denen kein Assistent die Firma nennt",
        "pain_zero": "Für „{q}“ nennt kein Assistent {brand}; stattdessen wird {rival} genannt.",
        "pain_zero_nr": "Für „{q}“ nennt kein Assistent {brand}.",
        "pain_rival": "{rival} wird in {a} Antworten genannt, {brand} in {b}.",
        "pain_none": "{brand} wird in {n} von {t} Antworten genannt.",
        "t_vis": "{best} nennt {brand} am häufigsten, {worst} am seltensten",
        "t_vis_one": "{one} nennt {brand} in {p} % seiner Antworten",
        "vis_series": "Antworten, die die Firma nennen (%)",
        "t_trend": "Die Sichtbarkeit ging in {w} Wochen von {a} % auf {b} %",
        "t_trend_clear": "Die Sichtbarkeit ist von {a} % auf {b} % {dir}; die Bereiche überlappen nicht",
        "t_trend_noise": "Die Sichtbarkeit ging von {a} % auf {b} %, innerhalb der normalen Schwankung",
        "t_trend_first": "Erste Messung: noch kein Verlauf",
        "up": "gestiegen", "down": "gesunken",
        "trend_first": "Erste Messung, noch kein Verlauf. Der nächste Bericht vergleicht mit ihr.",
        "trend_note": "Anteil der Antworten, die die Firma nennen, pro Woche, mit dem 95-%-Bereich. Eine Veränderung zählt nur, wenn sich die Bereiche nicht überlappen. Wochen mit weniger als {n} Antworten: noch nicht klar.",
        "trend_unclear": "Noch nicht klar: in einigen Wochen zu wenige Antworten.",
        "s_rate": "Nennquote (%)", "s_lo": "95-%-Bereich, unten", "s_hi": "95-%-Bereich, oben",
        "t_q": "Bei {n} von {t} Kernfragen gibt es keine klare Antwort für {brand}",
        "t_q_all": "Bei jeder Kernfrage nennt mindestens ein Assistent {brand}",
        "t_q_more": "Kernfragen, Fortsetzung: wer stattdessen genannt wird",
        "col_q": "Frage", "col_comp": "Stattdessen genannt",
        "t_comp": "{name} wird häufiger genannt als {brand}", "t_comp_none": "Wettbewerber in den Antworten",
        "t_comp_eq": "{brand} wird so oft genannt wie {name}",
        "comp_series": "Antworten, die den Namen nennen",
        "t_src": "Die Assistenten lesen {n} Seiten, auf denen {brand} nicht genannt wird",
        "t_src_all": "Die Seiten, die die Assistenten am meisten lesen",
        "src_top": "Am meisten gelesen", "src_gap": "Ziele: gelesen, aber {brand} fehlt",
        "col_site": "Website", "col_ans": "Antworten", "col_named": "Marke genannt",
        "t_site": "Der Website-Check fand {n} Punkte zum Beheben",
        "t_site_one": "Der Website-Check fand einen Punkt zum Beheben", "fix": "Lösung",
        "t_change": "Seit der letzten Prüfung: {g} dazugekommen, {l} verloren",
        "gained": "Dazugekommen", "lost": "Verloren", "newsrc": "Neue Quellen", "none": "keine",
        "ch_row": "{q} ({a})",
        "t_next": "Drei Schritte, die die größten Lücken schließen",
        "todo_zero": "Eine Antwortseite zu „{q}“ veröffentlichen. Dort nennt kein Assistent {brand}.",
        "todo_comp": "Die eigenen Seiten mit denen von {n} vergleichen, wo {n} statt der Firma genannt wird. Fehlende Fakten, Zahlen und Beispiele ergänzen.",
        "todo_src": "{brand} auf {d} bringen (Eintrag, Gastbeitrag, Listung). Die Assistenten lesen diese Seite und nennen dabei andere.",
        "todo_top": "{brand} auf {d} bringen. Die Assistenten zitieren die Seite oft.",
        "todo_find": "Auf der Website beheben: {f}",
        "todo_run": "Nächste Woche erneut prüfen, ob sich etwas verändert hat.",
        "t_method": "Wie gemessen wurde und was die Zahlen nicht zeigen",
        "m_questions": "Fragen: {n} Kernfragen, insgesamt {t} gestellt",
        "m_assistants": "Assistenten: {a}", "m_models": "Modelle: {m}", "m_dates": "Beantwortet: {d}",
        "m_answers": "Antworten: {n} (jeweils die neueste pro Frage und Assistent)",
        "m_corr": "Ein Anstieg nach der Veröffentlichung einer Seite ist eine Korrelation, kein Beweis. Die Assistenten ändern sich mit der Zeit.",
        "m_vary": "Antworten schwanken zwischen Durchläufen und können von den Apps abweichen. Ein einzelnes Ergebnis ist eine Momentaufnahme; das Signal ist der Verlauf über mehrere Wochen.",
        "m_small": "Noch nicht klar: {w} (zu wenige Antworten).",
        "m_skipped": "Wegen fehlender Daten ausgelassen: {s}",
        "sk_trend": "Verlauf", "sk_site": "Website", "sk_change": "Veränderungen", "sk_src": "Quellen", "sk_comp": "Wettbewerber", "sk_logo": "Logo",
        "t_app": "Anhang: Was {a} geantwortet hat", "t_app_q": "„{q}“", "app_note": "{a}, {d}, im Wortlaut und gekürzt",
        "pct": "{v} %",
    },
}
MONTHS = {
    "en": ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    "de": ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
}


# ---------- Input ----------
def load_input(path: str, backup: bool, data_dir: Path) -> dict:
    """One normalised dict from an export or a backup file; missing parts stay empty."""
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    if backup or raw.get("kind") == "geo-engine-backup":
        if raw.get("kind") != "geo-engine-backup" or not isinstance(raw.get("company"), dict):
            raise SystemExit("Not a GEO Engine backup file (kind: geo-engine-backup).")
        c = raw["company"]
        demo = c.get("demo") or {}
        return {
            "brand": c.get("brand") or {}, "questions": c.get("questions") or [],
            "competitors": c.get("competitors") or demo.get("competitors") or [],
            "results": demo.get("results") or {}, "answers": demo.get("answers") or {},
            "cited_sources": demo.get("cited_sources") or [], "trend": demo.get("trend") or [],
            "trend_ci": demo.get("trend_ci") or [], "findings": c.get("audit") or [],
            "audit_meta": demo.get("audit_meta") or {},
        }
    setup = raw.get("setup") or {}
    brand = setup.get("brand")
    questions = setup.get("questions")
    findings = (raw.get("site_audit") or {}).get("findings")
    if not brand or not questions:  # an export of the demo data carries no setup: use the folder it came from
        brand = brand or _read(data_dir / "brand.json", {})
        questions = questions or _read(data_dir / "questions.json", [])
    if findings is None and (raw.get("audit_meta") or {}).get("pages"):
        findings = _read(data_dir / "audit_actions.json", [])
    return {
        "brand": brand, "questions": questions, "competitors": raw.get("competitors") or [],
        "results": raw.get("results") or {}, "answers": raw.get("answers") or {},
        "cited_sources": raw.get("cited_sources") or [], "trend": raw.get("trend") or [],
        "trend_ci": raw.get("trend_ci") or [], "findings": findings or [], "audit_meta": raw.get("audit_meta") or {},
    }


def _read(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def parse_code(code: str) -> list[tuple[str, int | None]]:
    """"c2 m4 a" -> [("cited", 2), ("named", 4), ("absent", None)]; n or anything else is "notrun"."""
    out = []
    for part in str(code or "").split():
        m = re.fullmatch(r"([cm])(\d+)", part)
        if m:
            out.append(("cited" if m.group(1) == "c" else "named", int(m.group(2))))
        elif part == "a":
            out.append(("absent", None))
        else:
            out.append(("notrun", None))
    return out


def host(url: str) -> str:
    h = urlparse(url if "//" in url else "//" + url).hostname or ""
    return h.lower().removeprefix("www.")


# ---------- Numbers ----------
class Data:
    """Everything the slides need, computed once from the input."""

    def __init__(self, inp: dict, lang: str):
        self.inp, self.lang = inp, lang
        self.brand = inp["brand"]
        self.name = self.brand.get("short") or self.brand.get("name") or ""
        self.domain = (self.brand.get("domain") or "").lower().removeprefix("www.")
        self.aliases = self.brand.get("aliases") or [x for x in (self.brand.get("name"), self.brand.get("short")) if x]
        self.competitors = list(inp["competitors"])
        self.questions = {q["id"]: q for q in inp["questions"] if q.get("id")}
        self.key_ids = [qid for qid, q in self.questions.items()
                        if q.get("key") and not q.get("about") and not q.get("about_brand") and qid in inp["results"]]
        self.status = {qid: parse_code(inp["results"][qid].get("r", "")) for qid in inp["results"]}
        self.latest_q = [(qid, a) for qid, items in inp["answers"].items() for a in items if not a.get("older")]
        self.latest = [a for _, a in self.latest_q]
        self.ran = [e for e, _ in ENGINES if any(
            len(self.status[q]) > i and self.status[q][i][0] != "notrun"
            for i, (eid, _) in enumerate(ENGINES) if eid == e for q in self.key_ids)]

    def text(self, qid: str) -> str:
        q = self.questions.get(qid) or {}
        base = q.get("text") or qid
        if q.get("lang") and q["lang"] != self.lang and q.get("tr"):
            return q["tr"]
        return base

    def st(self, qid: str, engine: str) -> str:
        codes = self.status.get(qid, [])
        idx = [e for e, _ in ENGINES].index(engine)
        return codes[idx][0] if idx < len(codes) else "notrun"

    def per_engine(self) -> list[tuple[str, int, int]]:
        """(engine, named or cited, answered) over the key questions."""
        out = []
        for e in self.ran:
            states = [self.st(q, e) for q in self.key_ids if self.st(q, e) != "notrun"]
            out.append((e, sum(s in ("cited", "named") for s in states), len(states)))
        return out

    def totals(self) -> tuple[int, int, int]:
        named = sum(n for _, n, _ in self.per_engine())
        total = sum(t for _, _, t in self.per_engine())
        cited = sum(1 for q in self.key_ids for e in self.ran if self.st(q, e) == "cited")
        return named, total, cited

    def gap_ids(self) -> list[str]:
        """Key questions where no assistant that ran names the brand."""
        out = []
        for q in self.key_ids:
            states = [self.st(q, e) for e in self.ran if self.st(q, e) != "notrun"]
            if states and all(s == "absent" for s in states):
                out.append(q)
        return out

    def rival(self, qid: str) -> str:
        return (self.inp["results"].get(qid) or {}).get("competitor") or ""

    def name_counts(self) -> list[tuple[str, int]]:
        """Answers naming each competitor, from the latest answers; the brand column is separate."""
        if not self.competitors:
            return []
        per = {c: 0 for c in self.competitors}
        for a in self.latest:
            if not a.get("text"):
                continue
            for p in set(detect_mention(a["text"], self.aliases, self.competitors).providers_mentioned):
                if p in per:
                    per[p] += 1
        if not any(per.values()):  # no answer text: fall back to the first rival per question
            for q in self.key_ids:
                if self.rival(q) in per:
                    per[self.rival(q)] += 1
        return sorted(((n, c) for n, c in per.items() if c), key=lambda x: (-x[1], x[0]))

    def brand_answers(self) -> int:
        return sum(1 for a in self.latest if a.get("text") and detect_mention(a["text"], self.aliases, []).mentioned) \
            if self.latest else 0

    def source_gaps(self) -> list[dict]:
        """External sites cited in at least two answers where the brand is named in fewer than half."""
        per: dict[str, dict] = {}
        for a in self.latest:
            for d in {host(u) for u in a.get("cited") or [] if u}:
                if not d or (self.domain and (d == self.domain or d.endswith("." + self.domain))):
                    continue
                g = per.setdefault(d, {"answers": 0, "named": 0})
                g["answers"] += 1
                g["named"] += 1 if a.get("named") else 0
        gaps = [{"domain": d, **g} for d, g in per.items() if g["answers"] >= 2 and g["named"] * 2 < g["answers"]]
        return sorted(gaps, key=lambda g: (-(g["answers"] - g["named"]), g["domain"]))

    def top_sources(self) -> list[dict]:
        own = self.domain
        out = [s for s in self.inp["cited_sources"] if s.get("kind") != "own" and not (own and s.get("name", "").endswith(own))]
        return sorted(out, key=lambda s: -s.get("cites", 0))

    def changes(self) -> dict | None:
        """Gained / lost / new sources against the newest older answer per question and assistant (original wording)."""
        older: dict[tuple[str, str], dict] = {}
        for qid, items in self.inp["answers"].items():
            for a in items:
                if a.get("older") and not a.get("variant"):
                    k = (qid, a["engine"])
                    if k not in older or a["date"] > older[k]["date"]:
                        older[k] = a
        if not older:
            return None
        gained, lost, new = [], [], set()
        for qid, items in self.inp["answers"].items():
            for a in items:
                if a.get("older") or a.get("variant") or (qid, a["engine"]) not in older:
                    continue
                before = older[(qid, a["engine"])]
                label = f"{self.text(qid)} ({ENGINE_NAME.get(a['engine'], a['engine'])})"
                if a.get("named") and not before.get("named"):
                    gained.append(label)
                if before.get("named") and not a.get("named"):
                    lost.append(label)
                new |= {host(u) for u in a.get("cited") or []} - {host(u) for u in before.get("cited") or []}
        new.discard("")
        return {"gained": gained, "lost": lost, "sources": sorted(new)}

    def weeks(self) -> list[dict]:
        """Trend points; an export without trend_ci only has plain rates, shown by position."""
        ci = [w for w in self.inp["trend_ci"] if isinstance(w, dict) and "rate" in w]
        if ci:
            return ci
        return [{"week": f"{i + 1}", "rate": r, "n": None, "lo": None, "hi": None} for i, r in enumerate(self.inp["trend"])
                if isinstance(r, int | float)]

    def findings(self) -> list[dict]:
        order = {"high": 0, "medium": 1, "low": 2}
        open_ = [f for f in self.inp["findings"] if isinstance(f, dict) and f.get("status", "open") == "open"
                 and isinstance(f.get(self.lang) or f.get("en"), list)]
        return sorted(open_, key=lambda f: order.get(f.get("priority"), 3))


# ---------- Slide helpers ----------
class Deck:
    def __init__(self):
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(13.333), Inches(7.5)

    def slide(self, title: str):
        s = self.prs.slides.add_slide(self.prs.slide_layouts[6])
        self.text(s, title, 0.7, 0.45, 11.9, 1.1, size=28, bold=True)
        return s

    def text(self, s, text, x, y, w, h, size=16, bold=False, color=INK, align=None, anchor=MSO_ANCHOR.TOP):
        box = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tf = box.text_frame
        tf.word_wrap = True
        tf.vertical_anchor = anchor
        for i, line in enumerate(str(text).split("\n")):
            p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            if align:
                p.alignment = align
            r = p.add_run()
            r.text = line
            r.font.name, r.font.size, r.font.bold, r.font.color.rgb = FONT, Pt(size), bold, color
        return box

    def bullets(self, s, items, x, y, w, h, size=16):
        box = self.text(s, "\n".join("• " + i for i in items), x, y, w, h, size=size)
        for p in box.text_frame.paragraphs:
            p.space_after = Pt(8)
        return box

    def table(self, s, rows, x, y, w, col_w, size=12, fills=None, row_h=0.42):
        """rows[0] is the header. fills = {(r, c): (background, text colour)}."""
        shape = s.shapes.add_table(len(rows), len(rows[0]), Inches(x), Inches(y), Inches(w), Inches(row_h * len(rows)))
        t = shape.table
        for c, cw in enumerate(col_w):
            t.columns[c].width = Inches(cw)
        for r, row in enumerate(rows):
            for c, val in enumerate(row):
                cell = t.cell(r, c)
                cell.text = str(val)
                bg, fg = (INK, WHITE) if r == 0 else ((WHITE, INK))
                if fills and (r, c) in fills:
                    bg, fg = fills[(r, c)]
                cell.fill.solid()
                cell.fill.fore_color.rgb = bg
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                for p in cell.text_frame.paragraphs:
                    for run in p.runs:
                        run.font.name, run.font.size, run.font.color.rgb = FONT, Pt(size), fg
                        run.font.bold = r == 0
        return t

    def chart(self, s, kind, cats, series, x, y, w, h, colors, legend=False, number_format='0'):
        data = CategoryChartData()
        data.categories = cats
        for name, vals in series:
            data.add_series(name, vals)
        gf = s.shapes.add_chart(kind, Inches(x), Inches(y), Inches(w), Inches(h), data)
        ch = gf.chart
        ch.font.name, ch.font.size = FONT, Pt(12)
        ch.has_legend = legend
        if legend:
            ch.legend.position, ch.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
        ch.has_title = False
        for i, ser in enumerate(ch.plots[0].series):
            col = colors[i % len(colors)]
            if kind == XL_CHART_TYPE.LINE_MARKERS:
                ser.format.line.color.rgb = col
                ser.smooth = False
            else:
                ser.format.fill.solid()
                ser.format.fill.fore_color.rgb = col
        pl = ch.plots[0]
        if kind != XL_CHART_TYPE.LINE_MARKERS:
            pl.has_data_labels = True
            pl.data_labels.number_format, pl.data_labels.number_format_is_linked = number_format, False
            pl.data_labels.font.size = Pt(12)
            pl.gap_width = 60
        ch.value_axis.has_major_gridlines = False
        ch.value_axis.tick_labels.font.size = Pt(11)
        ch.category_axis.tick_labels.font.size = Pt(12)
        return ch

    def logo(self, s, data_url, x, y, w, h) -> bool:
        raw = logo_bytes(data_url)
        if not raw:
            return False
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as im:
            iw, ih = im.size
        scale = min(w / iw, h / ih)
        pw, ph = iw * scale, ih * scale
        s.shapes.add_picture(io.BytesIO(raw), Inches(x), Inches(y), Inches(pw), Inches(ph))
        return True


def logo_bytes(data_url) -> bytes | None:
    """PNG or JPEG bytes of a brand.logo data URL; WebP is converted, SVG is not supported by PowerPoint."""
    m = re.fullmatch(r"data:image/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/=\s]+)", str(data_url or ""))
    if not m or m.group(1) == "svg+xml":
        return None
    try:
        raw = base64.b64decode(m.group(2))
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as im:
            if m.group(1) != "webp":
                return raw
            out = io.BytesIO()
            im.convert("RGBA").save(out, "PNG")
            return out.getvalue()
    except Exception:  # noqa: BLE001 - a broken logo must not stop the report
        return None


def pct(n: int, t: int) -> int:
    return round(100 * n / t) if t else 0


def period_from(d: Data, lang: str) -> str:
    dates = sorted(a["date"] for a in d.latest if a.get("date"))
    try:
        day = datetime.date.fromisoformat(dates[-1][:10]) if dates else None
    except ValueError:
        day = None
    return f"{MONTHS[lang][day.month - 1]} {day.year}" if day else ""


# ---------- Slides ----------
def build(inp: dict, lang: str, period: str = "", by: str = "") -> Presentation:
    t = TX[lang]
    d = Data(inp, lang)
    deck = Deck()
    brand = d.name or "?"
    skipped: list[str] = []
    named, total, cited = d.totals()
    gaps = d.gap_ids()
    period = period or period_from(d, lang)

    # 1. Title
    s = deck.prs.slides.add_slide(deck.prs.slide_layouts[6])
    has_logo = deck.logo(s, d.brand.get("logo"), 0.7, 0.6, 3.0, 1.2)
    if d.brand.get("logo") and not has_logo:
        skipped.append(t["sk_logo"])
    deck.text(s, t["kicker"], 0.7, 2.5, 11, 0.5, size=16, color=MUTED)
    deck.text(s, brand, 0.7, 3.0, 11.9, 1.3, size=44, bold=True)
    if period:
        deck.text(s, period, 0.7, 4.3, 11, 0.6, size=20)
    if by:
        deck.text(s, t["prepared"].format(name=by), 0.7, 5.0, 11, 0.5, size=14, color=MUTED)

    # 2. Summary: one sentence for the biggest gap, then three numbers
    if gaps:
        worst = max(gaps, key=lambda q: (bool(d.rival(q)), -d.key_ids.index(q)))
        sentence = (t["pain_zero"] if d.rival(worst) else t["pain_zero_nr"]).format(brand=brand, q=d.text(worst), rival=d.rival(worst))
    else:
        counts = d.name_counts()
        brand_n = d.brand_answers()
        if counts and counts[0][1] > brand_n:
            sentence = t["pain_rival"].format(rival=counts[0][0], a=counts[0][1], b=brand_n, brand=brand)
        else:
            sentence = t["pain_none"].format(n=named, t=total, brand=brand)
    s = deck.slide(sentence)
    stats = [(pct(named, total), "%", t["kn_named"].format(n=named, t=total)),
             (cited, "", t["kn_cited"]), (len(gaps), "", t["kn_gaps"])]
    deck.text(s, t["summary"], 0.7, 1.8, 6, 0.4, size=14, color=MUTED)
    for i, (num, unit, label) in enumerate(stats):
        x = 0.7 + i * 4.1
        deck.text(s, f"{num}{(' ' + unit) if unit else ''}", x, 2.4, 3.8, 1.2, size=54, bold=True,
                  color=ABSENT if i == 2 and num else INK)
        deck.text(s, label, x, 3.7, 3.6, 1.2, size=15, color=MUTED)

    # 3. Visibility per assistant
    per = d.per_engine()
    if per:
        rates = [(ENGINE_NAME[e], pct(n, tt)) for e, n, tt in per]
        if len(rates) > 1:
            best, worst_e = max(rates, key=lambda r: r[1]), min(rates, key=lambda r: r[1])
            title = t["t_vis"].format(best=best[0], worst=worst_e[0], brand=brand) if best[1] != worst_e[1] \
                else t["t_vis_one"].format(one=best[0], p=best[1], brand=brand)
        else:
            title = t["t_vis_one"].format(one=rates[0][0], p=rates[0][1], brand=brand)
        s = deck.slide(title)
        deck.chart(s, XL_CHART_TYPE.COLUMN_CLUSTERED, [r[0] for r in rates], [(t["vis_series"], [r[1] for r in rates])],
                   0.7, 1.7, 11.9, 5.2, [INK])

    # 4. Trend
    weeks = d.weeks()
    if weeks:
        if len(weeks) < 2:
            s = deck.slide(t["t_trend_first"])
            deck.text(s, f"{t['pct'].format(v=weeks[0]['rate'])}", 0.7, 2.2, 6, 1.4, size=60, bold=True)
            deck.text(s, t["trend_first"], 0.7, 3.8, 11, 1.0, size=18, color=MUTED)
        else:
            a, b = weeks[0], weeks[-1]
            have_ci = all(w.get("lo") is not None and w.get("hi") is not None for w in (a, b))
            if have_ci and (b["lo"] > a["hi"] or b["hi"] < a["lo"]):
                title = t["t_trend_clear"].format(a=a["rate"], b=b["rate"], dir=t["up"] if b["rate"] >= a["rate"] else t["down"])
            elif have_ci:
                title = t["t_trend_noise"].format(a=a["rate"], b=b["rate"])
            else:
                title = t["t_trend"].format(a=a["rate"], b=b["rate"], w=len(weeks))
            s = deck.slide(title)
            series = [(t["s_rate"], [w["rate"] for w in weeks])]
            colors = [INK]
            if all(w.get("lo") is not None for w in weeks):
                series += [(t["s_lo"], [w["lo"] for w in weeks]), (t["s_hi"], [w["hi"] for w in weeks])]
                colors += [NAMED, NAMED]
            ch = deck.chart(s, XL_CHART_TYPE.LINE_MARKERS, [str(w["week"]) for w in weeks], series, 0.7, 1.7, 11.9, 4.4,
                            colors, legend=True)
            ch.value_axis.maximum_scale, ch.value_axis.minimum_scale = 100, 0
            small = [str(w["week"]) for w in weeks if w.get("n") is not None and w["n"] < MIN_WEEK_ANSWERS]
            note = t["trend_note"].format(n=MIN_WEEK_ANSWERS) + (" " + t["trend_unclear"] if small else "")
            deck.text(s, note, 0.7, 6.2, 11.9, 0.9, size=12, color=MUTED)
    else:
        skipped.append(t["sk_trend"])

    # 5-6. Key questions
    if d.key_ids and d.ran:
        no_clear = len(gaps)
        title = t["t_q"].format(n=no_clear, t=len(d.key_ids), brand=brand) if no_clear else t["t_q_all"].format(brand=brand)
        for page in range(0, len(d.key_ids), ROWS_PER_SLIDE):
            ids = d.key_ids[page:page + ROWS_PER_SLIDE]
            s = deck.slide(title if page == 0 else t["t_q_more"])
            rows = [[t["col_q"]] + [ENGINE_NAME[e] for e in d.ran] + [t["col_comp"]]]
            fills = {}
            for r, qid in enumerate(ids, start=1):
                row = [short(d.text(qid), 90)]
                for c, e in enumerate(d.ran, start=1):
                    k = d.st(qid, e)
                    row.append(t[k])
                    fills[(r, c)] = {"cited": (CITED, WHITE), "named": (NAMED, INK), "absent": (ABSENT, WHITE),
                                     "notrun": (SOFT, MUTED)}[k]
                row.append(d.rival(qid))
                rows.append(row)
            w = 11.9
            engine_w = 1.4
            q_w = w - engine_w * len(d.ran) - 2.4
            deck.table(s, rows, 0.7, 1.7, w, [q_w] + [engine_w] * len(d.ran) + [2.4], size=12, fills=fills, row_h=0.56)

    # 7. Competitors
    counts = d.name_counts()
    if counts:
        top = counts[0]
        brand_n = d.brand_answers() if d.latest else None
        if brand_n is None:
            title = t["t_comp_none"]
        elif top[1] > brand_n:
            title = t["t_comp"].format(name=top[0], brand=brand)
        elif top[1] == brand_n:
            title = t["t_comp_eq"].format(brand=brand, name=top[0])
        else:
            title = t["t_comp_none"]
        s = deck.slide(title)
        shown = counts[:8]
        cats = [n for n, _ in shown]
        vals = [c for _, c in shown]
        if brand_n is not None:
            cats, vals = [brand] + cats, [brand_n] + vals
        ch = deck.chart(s, XL_CHART_TYPE.BAR_CLUSTERED, cats, [(t["comp_series"], vals)], 0.7, 1.7, 11.9, 5.2, [NAMED])
        ch.category_axis.reverse_order = True
        if brand_n is not None:  # the brand's bar in the accent ink so it stands out
            ch.plots[0].series[0].points[0].format.fill.solid()
            ch.plots[0].series[0].points[0].format.fill.fore_color.rgb = INK
    else:
        skipped.append(t["sk_comp"])

    # 8. Sources
    tops, source_gaps = d.top_sources(), d.source_gaps()
    if tops or source_gaps:
        s = deck.slide(t["t_src"].format(n=len(source_gaps), brand=brand) if source_gaps else t["t_src_all"])
        deck.text(s, t["src_top"], 0.7, 1.7, 5.7, 0.4, size=14, bold=True)
        rows = [[t["col_site"], t["col_ans"]]] + [[x["name"], x["cites"]] for x in tops[:8]]
        if tops:
            deck.table(s, rows, 0.7, 2.2, 5.7, [4.2, 1.5], size=13)
        if source_gaps:
            deck.text(s, t["src_gap"].format(brand=brand), 6.9, 1.7, 5.7, 0.4, size=14, bold=True, color=ABSENT)
            rows = [[t["col_site"], t["col_ans"], t["col_named"]]] + [[g["domain"], g["answers"], g["named"]] for g in source_gaps[:8]]
            deck.table(s, rows, 6.9, 2.2, 5.7, [3.3, 1.2, 1.2], size=13,
                       fills={(r, 0): (WHITE, ABSENT) for r in range(1, len(rows))})
    else:
        skipped.append(t["sk_src"])

    # 9. Website
    finds = d.findings()
    if finds:
        title = t["t_site"].format(n=len(finds)) if len(finds) > 1 else t["t_site_one"]
        s = deck.slide(title)
        rows = [[t["col_site"], t["fix"]]]
        for f in finds[:5]:
            parts = f.get(lang) or f.get("en")
            rows.append([short(parts[0], 80), short(parts[2] if len(parts) > 2 else parts[1], 190)])
        rows[0][0] = {"en": "Finding", "de": "Befund"}[lang]
        deck.table(s, rows, 0.7, 1.7, 11.9, [4.0, 7.9], size=13, row_h=0.8)
    else:
        skipped.append(t["sk_site"])

    # 10. What changed
    ch_data = d.changes()
    if ch_data:
        s = deck.slide(t["t_change"].format(g=len(ch_data["gained"]), l=len(ch_data["lost"])))
        cols = [(t["gained"], ch_data["gained"]), (t["lost"], ch_data["lost"]), (t["newsrc"], ch_data["sources"])]
        for i, (head, items) in enumerate(cols):
            x = 0.7 + i * 4.1
            deck.text(s, head, x, 1.7, 3.8, 0.4, size=14, bold=True, color=ABSENT if i == 1 else INK)
            deck.bullets(s, [short(x_, 80) for x_ in items[:6]] or [t["none"]], x, 2.2, 3.8, 4.5, size=13)
    else:
        skipped.append(t["sk_change"])

    # 11. Next steps (rules, no model call)
    steps = next_steps(d, t, brand, gaps, finds, source_gaps, tops)
    s = deck.slide(t["t_next"])
    for i, step in enumerate(steps[:3]):
        y = 1.8 + i * 1.7
        deck.text(s, str(i + 1), 0.7, y, 0.8, 1.2, size=40, bold=True, color=ABSENT)
        deck.text(s, step, 1.6, y + 0.1, 11, 1.4, size=18)

    # 12. Method and limits
    models = sorted({a.get("model") for a in d.latest if a.get("model")})
    dates = sorted({a.get("date") for a in d.latest if a.get("date")})
    lines = [t["m_questions"].format(n=len(d.key_ids), t=len(d.questions) or len(d.key_ids)),
             t["m_assistants"].format(a=", ".join(ENGINE_NAME[e] for e in d.ran) or "–")]
    if models:
        lines.append(t["m_models"].format(m=", ".join(models)))
    if dates:
        lines.append(t["m_dates"].format(d=dates[0] if len(dates) == 1 else f"{dates[0]} – {dates[-1]}"))
    if d.latest:
        lines.append(t["m_answers"].format(n=len(d.latest)))
    small = [str(w["week"]) for w in weeks if w.get("n") is not None and w["n"] < MIN_WEEK_ANSWERS]
    if small:
        lines.append(t["m_small"].format(w=", ".join(small)))
    lines += [t["m_corr"], t["m_vary"]]
    if skipped:
        lines.append(t["m_skipped"].format(s=", ".join(skipped)))
    s = deck.slide(t["t_method"])
    deck.bullets(s, lines, 0.7, 1.7, 11.9, 5.4, size=15)

    # 13+. Appendix: excerpts for up to 5 gap questions
    for qid in gaps[:5]:
        pick = next((a for q, a in d.latest_q if q == qid and a.get("text") and not a.get("variant")
                     and a.get("engine") in d.ran and not a.get("named")), None)
        if not pick:
            continue
        s = deck.slide(t["t_app"].format(a=ENGINE_NAME.get(pick["engine"], pick["engine"])))
        deck.text(s, t["t_app_q"].format(q=d.text(qid)), 0.7, 1.5, 11.9, 0.8, size=16, bold=True)
        deck.text(s, excerpt(pick["text"]), 0.7, 2.4, 11.9, 3.9, size=14)
        deck.text(s, t["app_note"].format(a=ENGINE_NAME.get(pick["engine"], pick["engine"]), d=pick.get("date") or "–"),
                  0.7, 6.5, 11.9, 0.5, size=12, color=MUTED)
    return deck.prs


def short(text: str, n: int) -> str:
    text = re.sub(r"\s+", " ", str(text)).strip()
    return text if len(text) <= n else text[:n - 1].rsplit(" ", 1)[0] + "…"


def excerpt(text: str) -> str:
    """The answer as given, cut at a word boundary when long; paragraphs stay."""
    text = str(text).strip()
    if len(text) <= MAX_EXCERPT:
        return text
    return text[:MAX_EXCERPT].rsplit(" ", 1)[0] + " …"


def next_steps(d: Data, t: dict, brand: str, gaps: list[str], finds: list[dict], source_gaps: list[dict], tops: list[dict]) -> list[str]:
    steps = []
    if gaps:
        steps.append(t["todo_zero"].format(q=d.text(gaps[0]), brand=brand))
    counts = d.name_counts()
    if counts and counts[0][1] > d.brand_answers():
        steps.append(t["todo_comp"].format(n=counts[0][0]))
    if source_gaps:
        steps.append(t["todo_src"].format(d=source_gaps[0]["domain"], brand=brand))
    elif tops:
        steps.append(t["todo_top"].format(d=tops[0]["name"], brand=brand))
    if finds:
        parts = finds[0].get(d.lang) or finds[0].get("en")
        steps.append(t["todo_find"].format(f=short(parts[0], 90)))
    steps.append(t["todo_run"])
    return steps[:3]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--export", help="Export of scripts/export_monitoring.py.")
    src.add_argument("--backup", help="Backup file saved in the app (kind: geo-engine-backup).")
    ap.add_argument("--lang", choices=["de", "en"], default="en")
    ap.add_argument("--period", default="", help='Shown on the title slide, e.g. "December 2026". Default: month of the newest answer.')
    ap.add_argument("--by", default="", help='"Prepared by" on the title slide.')
    ap.add_argument("--data-dir", default=str(ROOT / "data"),
                    help="Folder with brand.json and questions.json for an export without a setup (the demo export).")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    try:
        inp = load_input(args.export or args.backup, bool(args.backup), Path(args.data_dir))
    except (OSError, json.JSONDecodeError) as e:
        print(f"Cannot read the input: {e}", file=sys.stderr)
        return 1
    if not inp["results"] or not inp["brand"]:
        print("The input has no results or no brand: nothing to report.", file=sys.stderr)
        return 1
    prs = build(inp, args.lang, args.period, args.by)
    prs.save(args.out)
    print(f"Wrote {len(prs.slides)} slides -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
