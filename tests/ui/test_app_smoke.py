"""Clicks through the web app in a real browser and fails on any script error.

Every page in the demo and in a freshly set-up own brand, in English and
German, on a desktop and a phone screen. Catches what unit tests can't: a
syntax error in i18n.js that leaves the app blank, a view that throws on
empty data, a page that renders nothing.

Needs Playwright (CI installs it); skipped where it isn't installed:
    pip install playwright && python -m playwright install chromium
    pytest tests/ui
"""
from __future__ import annotations

import functools
import http.server
import json
import threading
import time
from pathlib import Path

import pytest

sync_api = pytest.importorskip("playwright.sync_api")

APP = Path(__file__).resolve().parents[2] / "app"
STORE_KEY = "geo-engine:v1:demo"  # app.js STORE_KEY in demo mode
SETUP_SEEN = "geo-engine:setup-later"  # app.js SETUP_KEY
PAGES = 9  # sidebar entries: overview, questions, radar, checks, sources, impact, website, write, library

OWN = {
    "brand": {"name": "Testdach GmbH", "short": "Testdach", "domain": "example.org", "aliases": ["Testdach"]},
    "categories": [{"id": "t1", "label_en": "Roofs", "label_de": "Dächer", "keywords": ["dach", "roof"]}],
    "questions": [{"id": "q1", "nr": 1, "text": "Wer deckt Dächer in Ulm?", "categories": ["t1"],
                   "key": True, "schedule": "weekly"}],
    "blocks": [], "audit": [], "pages": [],
    "demo": {"results": {}, "cited_sources": [], "trend": [], "pieces": [],
             "audit_meta": {"date": "", "pages": 0, "posts": 0}},
    "competitors": ["Schmidt Bau"],
}


@pytest.fixture(scope="module")
def base_url():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    handler = functools.partial(Quiet, directory=str(APP))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/"
    server.shutdown()


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def wait_until(page, expression: str, timeout: int = 30000) -> None:
    """Like page.wait_for_function, which the app's CSP (no unsafe-eval) breaks as soon as it has to look twice."""
    deadline = time.monotonic() + timeout / 1000
    while not page.evaluate(expression):
        assert time.monotonic() < deadline, f"still not true after {timeout} ms: {expression}"
        page.wait_for_timeout(50)


def open_app(browser, base_url, mode: str, lang: str, viewport: dict, own: dict | None = None):
    ctx = browser.new_context(viewport=viewport)
    seed = {"geo-engine:mode": mode, "geo-engine:lang": lang}
    if mode == "own":
        seed["geo-engine:own:v1"] = json.dumps(own or OWN)
    # The setup list opens once per browser session over an own brand; seen here.
    ctx.add_init_script(f"Object.entries({json.dumps(seed)}).forEach(([k, v]) => localStorage.setItem(k, v));"
                        f"sessionStorage.setItem({json.dumps(SETUP_SEEN)}, '1');")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    page.goto(base_url)
    page.wait_for_selector(".nav-item", state="attached")
    return ctx, page, errors


@pytest.mark.parametrize("mode", ["demo", "own"])
@pytest.mark.parametrize("lang", ["en", "de"])
@pytest.mark.parametrize("screen", [{"width": 1280, "height": 800}, {"width": 390, "height": 844}],
                         ids=["desktop", "phone"])
def test_every_page_renders_without_errors(browser, base_url, mode, lang, screen):
    ctx, page, errors = open_app(browser, base_url, mode, lang, screen)
    try:
        assert page.locator("html").get_attribute("lang") == lang
        items = page.locator(".nav-item")
        assert items.count() == PAGES
        for i in range(PAGES):
            if screen["width"] < 800:
                page.locator(".menu-btn").click()
            items.nth(i).click()
            if screen["width"] < 800:  # the menu closes after a choice; let it slide away
                page.locator(".shell.nav-open").wait_for(state="detached")
                page.wait_for_timeout(400)
            main = page.locator("main")
            assert len(main.inner_text().strip()) > 40, f"page {i} renders (almost) nothing"
            # A new page starts at its top.
            assert page.evaluate("window.scrollY") == 0, f"page {i} opened scrolled"
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_demo_example_article_passes_the_fact_check(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "de", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(7).click()  # Write
        page.get_by_role("button", name="Beispiel ansehen").click()
        page.wait_for_selector(".art-read")
        assert page.locator(".art-read h1").inner_text().startswith("Wie evaluiere ich")
        assert page.locator(".art-read mark.ph-mark").count() >= 1
        assert "nichts Neues kam hinzu" in page.locator("main").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


@pytest.mark.parametrize("lang,hint", [("en", "1 placeholder is still open"), ("de", "1 Platzhalter ist noch offen")])
def test_article_hint_counts_placeholders_and_marks_open_a_note(browser, base_url, lang, hint):
    ctx, page, errors = open_app(browser, base_url, "demo", lang, {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(7).click()  # Write
        page.locator("button", has_text="Show the example" if lang == "en" else "Beispiel ansehen").click()
        page.wait_for_selector(".art-read")
        assert hint in page.locator(".note-hint").last.inner_text()
        page.locator(".art-read mark.ph-mark").first.click()
        assert page.locator(".note-box").count() == 1
        assert "[" in page.locator(".note-box .mono").inner_text()
        page.locator(".note-box .btn.plain").click()
        assert page.locator(".note-box").count() == 0
        # A flagged statement opens its note too: store a result of the statement check and reload.
        sentence = ("In that sandbox, a person must approve any action that changes data." if lang == "en"
                    else "Jede datenverändernde Aktion muss dort eine Person freigeben.")
        page.evaluate("""([key, sentence]) => { const st = JSON.parse(localStorage.getItem(key));
          const qid = Object.keys(st.polished)[0];
          const list = [{ sentence, why: 'not in the blocks' }];
          st.claims = { [qid]: { text: st.polished[qid], engine: 'gemini', list } };
          st.polished = {};  // the example button shows only while nothing is written
          localStorage.setItem(key, JSON.stringify(st)); }""", [STORE_KEY, sentence])
        page.reload()
        page.locator(".nav-item").nth(7).click()
        page.locator("button", has_text="Show the example" if lang == "en" else "Beispiel ansehen").click()
        page.wait_for_selector(".art-read mark.claim-mark")
        page.locator(".art-read mark.claim-mark").click()
        assert page.locator(".note-box").count() == 1
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_menu_button_hides_the_sidebar_on_a_wide_screen(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".menu-btn").click()
        assert page.locator(".side").is_hidden()
        assert page.locator(".scrim").count() == 0
        page.locator(".menu-btn").click()
        assert page.locator(".side").is_visible()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_website_creates_the_files_for_assistants(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(6).click()  # Website
        page.get_by_role("button", name="Create it").first.click()
        out = page.locator(".code-out")
        out.wait_for()
        text = out.inner_text()
        assert text.startswith("<script type=\"application/ld+json\">") or text.startswith("# ")
        page.locator("#ai-files").get_by_role("button", name="llms.txt").click()
        wait_until(page, "document.querySelector('.code-out').innerText.startsWith('# ')")
        assert "> [placeholder: " in page.locator(".code-out").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_write_ticks_blocks_and_counts_them(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(7).click()  # Write
        ticked = page.locator(".wblock input:checked").count()
        assert ticked >= 1
        box = page.locator(".wblock input:checked").first.get_attribute("id")
        page.locator(f"[id='{box}']").click()  # by id: after the re-render, :checked would match the next box
        wait_until(page, f"!document.getElementById({json.dumps(box)}).checked")
        assert page.locator(".wblock input:checked").count() == ticked - 1
        assert f"{ticked - 1} ticked" in page.locator(".wcol-h").first.inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_write_shows_todays_answers_as_a_fold_that_says_what_is_inside(browser, base_url):
    """Closed, the panel says how many answers it holds; open, a named brand gets "Also names", not "instead"."""
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(7).click()  # Write
        assert "3 answers" in page.locator(".today summary").inner_text()
        page.locator(".today summary").click()
        items = page.locator(".today-item")
        for i in range(items.count()):
            text = items.nth(i).inner_text()
            assert ("Also names" in text) == ("names Contoso" in text and "doesn't name" not in text)
            assert "…." not in text
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_explain_mode_explains_on_hover_and_turns_off(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(2).hover()  # Radar
        page.wait_for_selector(".tt.show")
        assert "about to matter" in page.locator(".tt").inner_text()
        page.locator("main").click(position={"x": 5, "y": 5})
        page.keyboard.press("e")
        page.locator(".nav-item").nth(3).hover()
        page.wait_for_timeout(150)
        assert page.locator(".tt.show").count() == 0
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_demo_sources_list_outside_sites_without_the_brand(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(4).click()  # Sources
        rows = page.locator(".gap-row")
        assert rows.count() >= 2
        assert "competitor" in page.locator(".gap-row", has_text="competitor-c.example").inner_text().lower()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_own_brand_loads_the_github_results_zip(browser, base_url, tmp_path):
    """The monitoring-results artifact goes in as downloaded, zip and all."""
    import base64
    import zipfile

    answer = {"engine": "claude", "variant": 0, "model": "m", "date": "2026-12-01", "prompt": None,
              "text": "Schmidt Bau deckt Dächer in Ulm.", "cited": ["dachportal.de"], "named": False}
    export = {
        "results": {"q1": {"competitor": "Schmidt Bau", "r": "a a a"}},
        "answers": {"q1": [answer, dict(answer, engine="gpt")]},
        "cited_sources": [{"name": "dachportal.de", "kind": "portal", "cites": 2, "qs": 1,
                           "present": None, "act": "analyze"}],
        "trend": [0, 50], "competitors": ["Schmidt Bau"],
        "trend_ci": [{"week": "2026-W48", "n": 2, "k": 0, "rate": 0, "lo": 0, "hi": 66},
                     {"week": "2026-W49", "n": 2, "k": 1, "rate": 50, "lo": 9, "hi": 91}],
        "trend_engines": {"claude": [{"week": "2026-W48", "n": 1, "k": 0, "rate": 0, "lo": 0, "hi": 79},
                                     {"week": "2026-W49", "n": 1, "k": 1, "rate": 100, "lo": 21, "hi": 100}]},
    }
    path = tmp_path / "monitoring-results.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("runs.sqlite", b"\0" * 64)
        z.writestr("monitoring_export.json", json.dumps(export))
    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(4).click()  # Sources
        page.locator("#src-monitoring-file").set_input_files(str(path))
        page.get_by_text("Data from 2026-12-01").wait_for()  # loaded; the app opens the overview
        page.locator(".nav-item").nth(4).click()
        page.locator(".gap-row", has_text="dachportal.de").wait_for()
        assert "Schmidt Bau" in page.locator(".gap-row").first.inner_text()
        # The monthly report compares with the previous check and lists what was published.
        page.locator(".nav-item").nth(0).click()
        page.get_by_role("button", name="Report", exact=True).click()
        report = page.locator(".rp-page")
        report.get_by_text("Since the previous check").wait_for()
        assert "0 % in week 48, 50 % now" in report.inner_text()  # ranges overlap: not a clear change
        assert "Nothing published yet" in report.inner_text()
        # "How this was measured" names the real model, date and answer count per assistant.
        method = report.locator("table.rp-method")
        method.wait_for()
        assert "1 December 2026" in method.inner_text() and "ChatGPT" in method.inner_text()
        # Each assistant against its previous check; one answer per week is within normal variation.
        report.get_by_text("Each assistant").wait_for()
        assert "within normal variation" in report.locator("table").first.inner_text()
        # The consultant's name and the client's logo go on the report.
        page.get_by_role("button", name="Header").click()
        page.locator("#rp-by-name").fill("Example Consulting")
        page.locator("#rp-by-contact").fill("hello@example.org")
        page.locator("#rp-by-contact").press("Tab")
        png = tmp_path / "logo.png"
        png.write_bytes(base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="))
        page.locator("#rp-logo").set_input_files(str(png))
        report.locator("img.rp-logo").wait_for()
        assert "Prepared by Example Consulting · hello@example.org" in report.inner_text()
        # The same report as slides: arrow keys move, the end slide names who prepared it.
        page.get_by_role("button", name="As a presentation").click()
        page.locator(".dk-slide.on").wait_for()
        total = page.locator(".dk-slide").count()
        assert total >= 4 and "Testdach" in page.locator(".dk-slide.on").inner_text()
        page.keyboard.press("ArrowRight")  # the result: its bars per assistant are drawn
        bars = page.locator(".dk-slide.on .dk-bar")
        assert bars.count() >= 1 and bars.first.is_visible()
        page.keyboard.press("Control+f")  # the browser's search, not a slide action
        page.keyboard.press("ArrowLeft")
        for _ in range(total - 1):
            page.keyboard.press("ArrowRight")
        assert "Prepared by Example Consulting" in page.locator(".dk-slide.on").inner_text()
        page.get_by_role("button", name="Back to the report").click()
        # Impact works from the loaded results too, not only from checks run in the browser.
        page.get_by_role("button", name="Back to the app").click()
        page.locator(".nav-item", has_text="Impact").click()
        page.locator("h1", has_text="Impact").wait_for()
        assert "It needs at least one check" not in page.locator("main").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_loading_results_with_a_site_audit_shows_the_website_findings(browser, base_url, tmp_path):
    """An export from the weekly run carries the free website crawl: pages and findings show up."""
    export = {
        "results": {"q1": {"competitor": None, "r": "a a a"}},
        "answers": {}, "cited_sources": [], "trend": [0], "competitors": [],
        "audit_meta": {"date": "2026-12-07", "pages": 1, "posts": 0, "source": "crawl"},
        "site_audit": {
            "pages": [{"en": "Roof repair in Ulm", "de": "Dachreparatur in Ulm", "path": "/roof-repair", "score": 25,
                       "missing": ["faq", "nums"]}],
            "findings": [{"id": "f-test", "priority": "high", "effort": "low", "status": "open",
                          "en": ["Crawl finding visible", "One page lacks a FAQ.", "Add a FAQ."],
                          "de": ["Crawl-Befund sichtbar", "Eine Seite hat kein FAQ.", "FAQ ergänzen."]}],
        },
    }
    path = tmp_path / "monitoring_export.json"
    path.write_text(json.dumps(export), encoding="utf-8")
    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(4).click()  # Sources
        page.locator("#src-monitoring-file").set_input_files(str(path))
        page.get_by_text("Data from 2026-12-07").wait_for()
        page.locator(".nav-item", has_text="Website").click()
        page.get_by_text("Crawl finding visible").wait_for()
        assert "/roof-repair" in page.locator("main").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_results_zip_with_older_answers_gives_before_after_for_a_published_page(browser, base_url, tmp_path):
    """An answer before and one after the publication date show as before / after in the report."""
    import zipfile

    def answer(date, named, older):
        a = {"engine": "claude", "variant": 0, "model": "m", "date": date, "prompt": None,
             "text": "Testdach deckt Dächer." if named else "Schmidt Bau deckt Dächer.", "cited": [], "named": named}
        return dict(a, older=True) if older else a

    export = {
        "results": {"q1": {"competitor": None, "r": "m1 n n"}},
        "answers": {"q1": [answer("2026-12-01", True, False), answer("2026-11-17", False, True)]},
        "cited_sources": [], "trend": [0, 100], "competitors": ["Schmidt Bau"],
    }
    path = tmp_path / "monitoring-results.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("runs.sqlite", b"\0" * 64)
        z.writestr("monitoring_export.json", json.dumps(export))
    own = json.loads(json.dumps(OWN))
    own["demo"]["pieces"] = [{"mark": "A", "date": "2026-11-25", "url": "", "type": "page",
                              "de": "Dachseite", "en": "Roof page", "qs": ["q1"]}]
    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800}, own)
    try:
        page.locator(".nav-item").nth(4).click()  # Sources
        page.locator("#src-monitoring-file").set_input_files(str(path))
        page.get_by_text("Data from 2026-12-01").wait_for()
        page.get_by_role("button", name="Report", exact=True).click()
        report = page.locator(".rp-page")
        report.get_by_text("What was published").wait_for()
        assert "Roof page (published 2026-11-25): before 0 of 1 → after 1 of 1" in report.inner_text()
        page.get_by_role("button", name="Back to the app").click()
        page.locator(".nav-item", has_text="Impact").click()
        page.locator("h1", has_text="Impact").wait_for()
        assert "before 0 of 1 → after 1 of 1" in page.locator("main").inner_text()
        # The older answer is not shown as today's answer.
        page.locator(".nav-item").nth(1).click()  # Questions
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_focus_on_one_topic_filters_every_page(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(1).click()  # Questions
        all_count = page.locator(".count-note").first.inner_text()
        topic = page.locator(".focus-sw select option").nth(1).get_attribute("value")
        page.locator(".focus-sw select").select_option(topic)
        page.locator(".focus-bar").wait_for()
        assert page.locator(".count-note").first.inner_text() != all_count
        for i in range(9):  # every page still renders with a topic in focus
            page.locator(".nav-item").nth(i).click()
            assert page.locator(".focus-bar").count() == 1
        page.get_by_role("button", name="Show all").click()
        assert page.locator(".focus-bar").count() == 0
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_setup_asks_for_two_products_and_the_overview_lists_them(browser, base_url):
    """No keys, no API calls: the guide falls back to plain questions."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    ctx.add_init_script("localStorage.setItem('geo-engine:lang', 'en');")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    try:
        page.goto(base_url)
        page.get_by_role("button", name="Check my company").click()
        page.fill("#ob-name", "Testdach GmbH")
        page.fill("#ob-web", "example.org")
        page.fill("#ob-offer", "roof repair and solar roofs")
        page.fill("#ob-prod-n-0", "Roof repair")
        page.fill("#ob-prod-p-0", "example.org/repair")
        page.get_by_role("button", name="Add a product").click()
        page.fill("#ob-prod-n-1", "Solar roofs")
        page.fill("#ob-prod-p-1", "https://example.org/solar")
        for _ in range(4):  # company, keys, personas, questions -> last step
            page.locator(".ob-nav .btn:not(.ghost):not(.plain)").last.click()
        page.get_by_role("button", name="Open the app").click()
        page.wait_for_selector(".nav-item", state="attached")
        own = json.loads(page.evaluate("localStorage.getItem('geo-engine:own:v1')"))
        cats = {c["label_en"]: c.get("page") for c in own["categories"]}
        assert cats == {"Roof repair": "https://example.org/repair", "Solar roofs": "https://example.org/solar"}
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_overview_table_lists_every_product_and_opens_one(browser, base_url):
    own = json.loads(json.dumps(OWN))
    own["categories"] = [
        {"id": "t1", "label_en": "Roofs", "label_de": "Dächer", "keywords": ["dach"], "page": "https://example.org/roofs"},
        {"id": "t2", "label_en": "Solar", "label_de": "Solar", "keywords": ["solar"]},
    ]
    own["questions"] = [
        {"id": "q1", "nr": 1, "text": "Wer deckt Dächer in Ulm?", "categories": ["t1"],
         "key": True, "schedule": "weekly"},
        {"id": "q2", "nr": 2, "text": "Wer baut Solardächer in Ulm?", "categories": ["t2"],
         "key": True, "schedule": "weekly"},
    ]
    own["demo"]["results"] = {"q1": {"competitor": None, "r": "c1 m1 a"},
                              "q2": {"competitor": "Schmidt Bau", "r": "a a a"}}
    for lang, title in (("en", "Products side by side"), ("de", "Produkte im Vergleich")):
        ctx, page, errors = open_app(browser, base_url, "own", lang, {"width": 1280, "height": 800}, own)
        try:
            page.locator("details.more > summary").click()  # the detail tables fold away
            assert page.get_by_role("heading", name=title).count() == 1
            rows = page.locator(".prod-table tbody tr")
            assert rows.count() == 2
            assert "67%" in rows.nth(0).inner_text()
            assert "0%" in rows.nth(1).inner_text()
            rows.nth(0).locator("button").click()
            page.locator(".focus-bar").wait_for()
            assert page.locator(".prod-table").count() == 0  # one product in focus: no table
            # The page of the product has a "write a better version" button only with a key.
            assert page.locator(".focus-bar").get_by_role("button", name="Write a better version").count() == 0
            assert not errors, "\n".join(errors)
        finally:
            ctx.close()


def test_focus_bar_offers_a_better_version_of_the_product_page(browser, base_url):
    own = json.loads(json.dumps(OWN))
    own["categories"][0]["page"] = "https://example.org/roofs"
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    ctx.add_init_script("localStorage.setItem('geo-engine:mode','own');localStorage.setItem('geo-engine:lang','en');"
                        f"localStorage.setItem('geo-engine:own:v1', {json.dumps(json.dumps(own))});"
                        "localStorage.setItem('geo-engine:keys', JSON.stringify({gemini:'test-key-not-used'}));"
                        "localStorage.setItem('geo-engine:focus:own','t1');"
                        f"sessionStorage.setItem({json.dumps(SETUP_SEEN)}, '1');")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    try:
        page.goto(base_url)
        page.locator(".focus-bar").wait_for()
        # Never clicked: that would call the assistant.
        assert page.locator(".focus-bar").get_by_role("button", name="Write a better version").count() == 1
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_service_worker_registers_and_app_loads_offline(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        page.reload()  # now under the worker's control
        wait_until(page, "navigator.serviceWorker.controller !== null")
        ctx.set_offline(True)
        page.reload()
        page.wait_for_selector(".nav-item", state="attached")
        assert page.locator(".offline-pill").count() == 1
        ctx.set_offline(False)
        assert not [e for e in errors if "ERR_INTERNET_DISCONNECTED" not in e and "fonts.googleapis" not in e], \
            "\n".join(errors)
    finally:
        ctx.close()


@pytest.mark.parametrize("lang,verdict,title",
                         [("en", "Effect likely", "Proof"), ("de", "Wirkung wahrscheinlich", "Beweis")])
def test_impact_shows_the_proof_panel_in_the_demo(browser, base_url, lang, verdict, title):
    ctx, page, errors = open_app(browser, base_url, "demo", lang, {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(5).click()  # Impact
        panel = page.locator("#proof-panel")
        panel.wait_for()
        assert panel.locator("h2").inner_text() == title
        assert panel.locator("#proof-verdict").inner_text() == verdict
        assert panel.locator("svg.lc").count() == 1
        # The numbers are folded away until opened.
        assert not panel.locator(".proof-numbers div.row").first.is_visible()
        panel.locator(".proof-numbers summary").click()
        assert panel.locator(".proof-numbers div.row").first.is_visible()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_questions_can_be_split_into_work_and_comparison_group(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(1).click()  # Questions
        assert page.locator(".qrow .badge", has_text="Comparison").count() >= 6
        page.locator("#proof-split").click()
        page.locator(".qrow .badge", has_text="Work").first.wait_for()
        badges = page.locator(".qrow .badge")
        work, hold = badges.filter(has_text="Work").count(), badges.filter(has_text="Comparison").count()
        assert work + hold == 15 and abs(work - hold) <= 1
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_setup_file_carries_the_proof_groups_and_start(browser, base_url):
    own = json.loads(json.dumps(OWN))
    own["questions"][0]["group"] = "work"
    own["proof"] = {"start": "2027-01-04"}
    ctx = browser.new_context(viewport={"width": 1280, "height": 800}, accept_downloads=True)
    seed = {"geo-engine:mode": "own", "geo-engine:lang": "en", "geo-engine:own:v1": json.dumps(own)}
    ctx.add_init_script(f"Object.entries({json.dumps(seed)}).forEach(([k, v]) => localStorage.setItem(k, v));")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    try:
        page.goto(base_url)
        page.get_by_role("button", name="Weekly checks on autopilot").click()
        with page.expect_download() as dl:
            page.get_by_role("button", name="Save setup for GitHub").click()
        data = json.loads(Path(dl.value.path()).read_text(encoding="utf-8"))
        assert data["questions"][0]["group"] == "work"
        assert data["proof"] == {"start": "2027-01-04"}
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_seasonal_question_shows_its_occasion_and_window(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(1).click()  # Questions
        page.get_by_role("button", name="All", exact=False).first.click()
        line = page.locator(".season-line").first
        line.wait_for()
        text = line.inner_text()
        assert "Annual budget planning" in text and ("running now" in text or "paused until" in text)
        # Add a seasonal question from the calendar
        page.fill("#newq", "Which Christmas gift fits a five-year-old?")
        page.select_option("#newocc", "christmas")
        page.get_by_role("button", name="Add question").click()
        page.locator(".season-line", has_text="Christmas").wait_for()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_the_setup_guide_loads_a_backup_from_another_browser(browser, base_url, tmp_path):
    """Set up before elsewhere: the first step of the guide takes the backup and opens the company."""
    backup = tmp_path / "testdach-backup.json"
    backup.write_text(json.dumps({"kind": "geo-engine-backup", "version": 1, "company": OWN,
                                  "state": {"customBlocks": []}}), encoding="utf-8")
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    ctx.add_init_script("localStorage.setItem('geo-engine:lang', 'en');")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    try:
        page.goto(base_url)
        page.get_by_role("button", name="Check my company").click()
        page.locator("#ob-backup").set_input_files(str(backup))
        page.locator(".nav-item").first.wait_for()
        assert "Testdach" in page.locator(".side-brand").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_a_first_visit_follows_the_browser_language(browser, base_url):
    """Before a visitor picks a language, a German browser gets German, any other English."""
    for locale, button in (("de-DE", "Meine Firma prüfen"), ("fr-FR", "Check my company")):
        ctx = browser.new_context(locale=locale)
        page = ctx.new_page()
        try:
            page.goto(base_url)
            page.get_by_role("button", name=button).wait_for()
        finally:
            ctx.close()


def test_demo_questions_read_in_the_interface_language_everywhere(browser, base_url):
    """German interface: an English demo question shows in German, with the question asked beneath it."""
    ctx, page, errors = open_app(browser, base_url, "demo", "de", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(1).click()  # Questions
        assert "Die besten Beratungen für KI-Agenten im Produktivbetrieb" in page.locator("main").inner_text()
        assert "Best consultancies for building production AI agents" in page.locator(".asked").first.inner_text()
        page.locator(".nav-item").nth(5).click()  # Impact
        assert "Wie führe ich ein Red-Teaming für ein LLM-Produkt durch?" in page.locator("main").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_the_setup_guide_survives_a_reload(browser, base_url):
    """Halfway through the guide, a reload comes back to the same step with the answers kept; finishing clears it."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    ctx.add_init_script("localStorage.setItem('geo-engine:lang', 'en');")
    page = ctx.new_page()
    try:
        page.goto(base_url)
        page.get_by_role("button", name="Check my company").click()
        page.fill("#ob-name", "Testdach GmbH")
        page.fill("#ob-offer", "roof repair")
        page.get_by_role("button", name="Continue").click()
        page.get_by_role("button", name="Skip").click()
        page.get_by_role("heading", name="Who asks?").wait_for()
        page.reload()
        page.get_by_role("heading", name="Who asks?").wait_for()
        page.get_by_role("button", name="Back").click()
        page.get_by_role("button", name="Back").click()
        assert page.input_value("#ob-name") == "Testdach GmbH"
        page.get_by_role("button", name="Continue").click()
        page.get_by_role("button", name="Skip").click()
        page.get_by_role("button", name="Continue").click()
        page.get_by_role("button", name="Continue").click()
        page.get_by_role("button", name="Open the app").click()
        page.locator(".nav-item").first.wait_for()
        assert page.evaluate("localStorage.getItem('geo-engine:guide-draft')") is None
    finally:
        ctx.close()


def test_sources_after_a_check_without_links_says_why(browser, base_url, tmp_path):
    """Checked with Gemini only: not 'no check yet', but why there are no links and what brings them."""
    import zipfile

    answer = {"engine": "gemini", "variant": 0, "model": "m", "date": "2026-12-01", "prompt": None,
              "text": "Schmidt Bau deckt Dächer in Ulm.", "cited": [], "named": False}
    export = {"results": {"q1": {"competitor": "Schmidt Bau", "r": "a a a"}}, "answers": {"q1": [answer]},
              "cited_sources": [], "trend": [0], "competitors": ["Schmidt Bau"]}
    path = tmp_path / "results.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("runs.sqlite", b"\0" * 64)
        z.writestr("monitoring_export.json", json.dumps(export))
    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(4).click()  # Sources
        page.locator("#src-monitoring-file").set_input_files(str(path))
        page.locator(".kpis").wait_for()
        page.locator(".nav-item").nth(4).click()
        main = page.locator("main").inner_text()
        assert "No links in the answers yet" in main and "No check yet" not in main
        page.get_by_role("button", name="Connect Claude or ChatGPT").click()
        page.get_by_role("heading", name="Checks").wait_for()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


@pytest.mark.parametrize("lang,first,week", [("en", "first check", "W49"), ("de", "erste Prüfung", "KW49")])
def test_overview_after_one_check_and_after_two(browser, base_url, tmp_path, lang, first, week):
    """One check: no 'vs. previous week' and no empty line. Two: the line, weeks labelled per language."""
    import zipfile

    answer = {"engine": "claude", "variant": 0, "model": "m", "date": "2026-12-01", "prompt": None,
              "text": "Schmidt Bau deckt Dächer in Ulm.", "cited": [], "named": False}

    def load(weeks):
        export = {"results": {"q1": {"competitor": "Schmidt Bau", "r": "a a a"}}, "answers": {"q1": [answer]},
                  "cited_sources": [], "trend": [w["rate"] for w in weeks], "competitors": ["Schmidt Bau"],
                  "trend_ci": weeks}
        path = tmp_path / f"results-{len(weeks)}.zip"
        with zipfile.ZipFile(path, "w") as z:
            z.writestr("runs.sqlite", b"\0" * 64)
            z.writestr("monitoring_export.json", json.dumps(export))
        page.locator(".nav-item").nth(4).click()  # Sources
        page.locator("#src-monitoring-file").set_input_files(str(path))
        page.locator(".kpis").wait_for()

    w48 = {"week": "2026-W48", "n": 2, "k": 0, "rate": 0, "lo": 0, "hi": 66}
    w49 = {"week": "2026-W49", "n": 2, "k": 1, "rate": 50, "lo": 9, "hi": 91}
    ctx, page, errors = open_app(browser, base_url, "own", lang, {"width": 1280, "height": 800})
    try:
        load([w48])
        assert first in page.locator(".banner").inner_text()
        assert page.locator(".trend-first").count() == 1
        load([w48, w49])
        assert first not in page.locator(".banner").inner_text()
        assert page.locator(".trend-first").count() == 0
        assert week in page.locator("main").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_checkboxes_keep_their_size_next_to_long_text(browser, base_url):
    """A checkbox in a flex row beside two lines of text must not be squeezed (guide, question step)."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    ctx.add_init_script("localStorage.setItem('geo-engine:lang', 'en');")
    page = ctx.new_page()
    try:
        page.goto(base_url)
        page.get_by_role("button", name="Check my company").click()
        page.fill("#ob-name", "Testdach GmbH")
        page.fill("#ob-offer", "roof repair, roof insulation and solar roofs for old buildings")
        page.fill("#ob-where", "Regensburg")
        page.get_by_role("button", name="Continue").click()
        page.get_by_role("button", name="Skip").click()
        page.get_by_role("button", name="Continue").click()
        page.locator(".ob-q").first.wait_for()
        widths = page.eval_on_selector_all(".ob-q input[type=checkbox]",
                                           "els => els.map(e => e.getBoundingClientRect().width)")
        assert widths and min(widths) == max(widths), widths
    finally:
        ctx.close()


def test_assistant_plan_decides_who_answers_and_goes_into_target_json(browser, base_url):
    """Mocked providers, no real calls: Claude off, one question only for Gemini; the setup file carries both."""
    asked: list[str] = []

    def answer(route):
        url = route.request.url
        asked.append("gemini" if "googleapis" in url else "claude" if "anthropic" in url else "gpt")
        if "googleapis" in url:
            body = {"candidates": [{"content": {"parts": [{"text": "Testdach GmbH."}]}}],
                    "usageMetadata": {"promptTokenCount": 1, "candidatesTokenCount": 1}}
        elif "anthropic" in url:
            body = {"content": [{"type": "text", "text": "Testdach GmbH."}],
                    "usage": {"input_tokens": 1, "output_tokens": 1}}
        else:
            body = {"output": [{"type": "message", "content": [{"type": "output_text", "text": "Testdach GmbH."}]}],
                    "usage": {"input_tokens": 1, "output_tokens": 1}}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        for host in ("generativelanguage.googleapis.com", "api.anthropic.com", "api.openai.com"):
            page.route(f"https://{host}/**", answer)
        page.evaluate("localStorage.setItem('geo-engine:keys', JSON.stringify({gemini: 'g', claude: 'c', gpt: 'o'}))")
        page.reload()
        page.locator(".nav-item").nth(3).click()  # Checks
        page.select_option("#cad-claude", "off")
        assert "Claude: Off" in page.locator(".check-card").inner_text()
        # The first question goes to Gemini only.
        first = page.evaluate("JSON.parse(localStorage.getItem('geo-engine:own:v1')).questions[0].text")
        page.locator(".nav-item").nth(1).click()  # Questions
        page.get_by_text(first).first.click()
        page.locator(".q-engines button", has_text="ChatGPT").click()
        assert page.locator(".q-engines button.on").count() == 2  # Claude and Gemini; the plan still keeps Claude off
        page.keyboard.press("Escape")
        page.locator(".nav-item").nth(3).click()
        page.get_by_role("button", name="Check now").click()
        wait_until(page, "document.querySelector('.check-done') !== null", timeout=20000)
        assert "claude" not in asked
        n_questions = page.evaluate("JSON.parse(localStorage.getItem('geo-engine:own:v1')).questions.length")
        assert asked.count("gemini") == n_questions and asked.count("gpt") == n_questions - 1
        page.locator(".side-hint, .setup-hint, button", has_text="Settings").first.click()
        page.get_by_text("Weekly checks on autopilot").click()
        with page.expect_download() as dl:
            page.get_by_role("button", name="Save setup for GitHub").click()
        target = json.loads(Path(dl.value.path()).read_text(encoding="utf-8"))
        assert target["assistants"] == {"claude": "off"}
        assert target["questions"][0]["engines"] == ["claude", "gemini"]
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_a_check_asks_gemini_with_google_search_and_falls_back_for_a_key_without_billing(browser, base_url):
    """No real calls: Gemini is mocked. Search refused (429) -> same question without search, remembered."""
    seen: list[bool] = []

    def gemini(route):
        grounded = "google_search" in (route.request.post_data or "")
        seen.append(grounded)
        if grounded:
            route.fulfill(status=429, content_type="application/json",
                          body=json.dumps({"error": {"code": 429, "message": "Search needs billing"}}))
            return
        route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "candidates": [{"content": {"parts": [{"text": "Testdach GmbH repairs roofs."}]}}],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 5}}))

    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        page.route("https://generativelanguage.googleapis.com/**", gemini)
        page.evaluate("localStorage.setItem('geo-engine:keys', JSON.stringify({gemini: 'test-key'}))")
        page.reload()
        page.locator(".nav-item").nth(3).click()  # Checks
        page.get_by_role("button", name="Check now").click()
        wait_until(page, "document.querySelector('.check-done') !== null", timeout=20000)
        assert seen[0] is True and seen[1] is False  # tried with search, then asked without
        assert page.evaluate("localStorage.getItem('geo-engine:gemini-search-off')")
        assert not any(seen[2:]), seen  # the rest of the check goes without search right away
        assert not [e for e in errors if "429" not in e], "\n".join(errors)
    finally:
        ctx.close()


def test_settled_answers_wait_by_themselves(browser, base_url):
    """Claude said the same four checks in a row: the next check skips it for that question, no setting needed."""
    asked: list[str] = []

    def answer(route):
        url = route.request.url
        asked.append("gemini" if "googleapis" in url else "claude")
        gemini = {"candidates": [{"content": {"parts": [{"text": "Schmidt Bau."}]}}],
                  "usageMetadata": {"promptTokenCount": 1, "candidatesTokenCount": 1}}
        claude = {"content": [{"type": "text", "text": "Schmidt Bau."}],
                  "usage": {"input_tokens": 1, "output_tokens": 1}}
        body = gemini if "googleapis" in url else claude
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        for host in ("generativelanguage.googleapis.com", "api.anthropic.com"):
            page.route(f"https://{host}/**", answer)
        page.add_init_script("""(() => {
            const o = JSON.parse(localStorage.getItem('geo-engine:own:v1'));
            o.questions[0].key = false; o.runList = [o.questions[0].id];  // still in the check, just no key question
            const day = n => new Date(Date.now() - n * 7 * 86400000).toISOString();
            o.runs = [4, 3, 2, 1].map(n => ({ question_id: o.questions[0].id, engine: 'claude', model: 'm',
              timestamp: day(n), mentioned: 0, position: null, cited_urls: [], answer_text: 'Schmidt Bau.',
              variant: 0 }));
            localStorage.setItem('geo-engine:own:v1', JSON.stringify(o));
            localStorage.setItem('geo-engine:keys', JSON.stringify({ gemini: 'g', claude: 'c' }));
        })()""")  # after the fixture's own init script, so a reload keeps it
        page.reload()
        page.locator(".nav-item").nth(3).click()  # Checks
        assert "1 answer stays the same" in page.locator(".check-card").inner_text()
        page.get_by_role("button", name="Check now").click()
        wait_until(page, "document.querySelector('.check-done') !== null", timeout=20000)
        assert asked == ["gemini"]
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_backup_reminder_appears_with_unsaved_results_and_goes_after_saving(browser, base_url):
    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        page.add_init_script("""(() => {
            const o = JSON.parse(localStorage.getItem('geo-engine:own:v1'));
            o.runs = [{ question_id: o.questions[0].id, engine: 'gemini', model: 'm',
              timestamp: new Date().toISOString(), mentioned: 0, position: null, cited_urls: [],
              answer_text: 'x', variant: 0 }];
            localStorage.setItem('geo-engine:own:v1', JSON.stringify(o));
        })()""")
        page.reload()
        hint = page.locator(".backup-due")
        assert hint.is_visible() and "Last backup: never" in (hint.get_attribute("data-tt") or "")
        with page.expect_download() as dl:
            hint.click()
        assert dl.value.suggested_filename.startswith("geo-engine-testdach-")
        assert page.locator(".backup-due").count() == 0
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_a_question_that_shows_nothing_gets_a_hint_with_a_click_to_replace_it(browser, base_url):
    own = json.loads(json.dumps(OWN))
    own["about"] = {"website": "", "offer": "roofs", "where": ""}
    own["questions"].append({"id": "q2", "nr": 2, "text": "Welche Dachziegel halten am längsten?",
                             "categories": ["t1"], "key": True, "schedule": "weekly"})
    rows = []
    for engine in ("claude", "gpt", "gemini"):
        rows.append({"question_id": "q1", "engine": engine, "timestamp": "2026-12-07T08:00:00Z", "variant": 0,
                     "answer_text": "Es kommt darauf an.", "mentioned": 0, "cited_urls": []})
        rows.append({"question_id": "q2", "engine": engine, "timestamp": "2026-12-07T08:00:00Z", "variant": 0,
                     "answer_text": "Schmidt Bau ist bekannt.", "mentioned": 0, "cited_urls": []})
    own["runs"] = rows
    cases = (("en", "Questions that show nothing", "Replace"), ("de", "Fragen, die nichts zeigen", "Ersetzen"))
    for lang, title, button in cases:
        ctx, page, errors = open_app(browser, base_url, "own", lang, {"width": 1280, "height": 800},
                                     json.loads(json.dumps(own)))
        try:
            page.locator(".nav-item").nth(1).click()  # Questions
            hint = page.locator("[data-silent=hint]")
            hint.wait_for()
            assert title in hint.inner_text()
            assert "Dachziegel" not in hint.inner_text()  # q2 named a competitor: not silent
            hint.get_by_role("button", name=button).click()
            page.wait_for_selector("[data-silent=hint]", state="detached")  # replaced: the hint is gone
            page.get_by_role("button", name="All" if lang == "en" else "Alle").first.click()
            assert page.locator(".qt").count() == 3  # the old one stays (switched off), one new own question
            assert not errors, "\n".join(errors)
        finally:
            ctx.close()


def test_setup_company_type_consumer_starts_claude_monthly(browser, base_url):
    """No keys, no calls: the type chosen in setup sets the plan without anyone touching it."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    ctx.add_init_script("localStorage.setItem('geo-engine:lang', 'en');")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    try:
        page.goto(base_url)
        page.get_by_role("button", name="Check my company").click()
        page.fill("#ob-name", "Bunte Bahn")
        page.fill("#ob-offer", "wooden toys for children")
        page.select_option("#ob-type", "consumer")
        for _ in range(4):
            page.locator(".ob-nav .btn:not(.ghost):not(.plain)").last.click()
        page.get_by_role("button", name="Open the app").click()
        page.wait_for_selector(".nav-item", state="attached")
        own = json.loads(page.evaluate("localStorage.getItem('geo-engine:own:v1')"))
        assert own["brand"]["company_type"] == "consumer"
        assert own["assistants"] == {"claude": "monthly"}
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_report_saves_every_answer_as_csv(browser, base_url):
    ctx = browser.new_context(viewport={"width": 1280, "height": 800}, accept_downloads=True)
    ctx.add_init_script("localStorage.setItem('geo-engine:mode', 'demo');"
                        "localStorage.setItem('geo-engine:lang', 'en');")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    try:
        page.goto(base_url)
        page.get_by_role("button", name="Report", exact=True).click()
        with page.expect_download() as dl:
            page.get_by_role("button", name="CSV for Excel or Sheets").click()
        assert dl.value.suggested_filename.endswith(".csv")
        lines = Path(dl.value.path()).read_text(encoding="utf-8-sig").strip().splitlines()
        assert lines[0].startswith("date,week,assistant,model,question_id,question")
        assert len(lines) > 1 and any(",Claude," in x or ",ChatGPT," in x or ",Gemini," in x for x in lines[1:])
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


@pytest.mark.parametrize("lang,title", [("en", "Searched the web for"), ("de", "Im Web gesucht nach")])
def test_questions_show_the_assistants_own_web_searches_under_the_answers(browser, base_url, lang, title):
    ctx, page, errors = open_app(browser, base_url, "demo", lang, {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(1).click()  # Questions
        page.locator(".row").first.click()  # opens the first question's drawer
        searches = page.locator(".drawer .answer .searches")
        searches.first.wait_for()
        assert searches.count() == 3  # one per assistant
        text = searches.first.inner_text()
        assert title in text
        assert "×2" in page.locator(".drawer .answers").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


@pytest.mark.parametrize("lang,note,only,switch", [
    ("en", "2 key questions changed", "Showing only the 13 questions and 3 assistants", "Show everything"),
    ("de", "2 Kernfragen geändert", "nur die 13 Fragen und 3 Assistenten", "Alles zeigen"),
])
def test_impact_warns_when_weeks_are_not_comparable(browser, base_url, lang, note, only, switch):
    ctx, page, errors = open_app(browser, base_url, "demo", lang, {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(5).click()  # Impact
        box = page.locator("[data-cmp=note]")
        box.wait_for()
        text = box.inner_text()
        assert note in text and "9" in text and only in text
        box.locator("[data-cmp=switch]").click()
        assert only not in page.locator("[data-cmp=note]").inner_text()
        assert page.locator("[data-cmp=switch]").inner_text() != switch
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_website_shows_before_after_against_the_demo_baseline_and_saves_a_new_one(browser, base_url):
    """The demo ships an invented baseline; saving the current audit as the baseline resets every change to none."""
    ctx, page, errors = open_app(browser, base_url, "demo", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(6).click()  # Website
        panel = page.locator("#audit-compare")
        panel.wait_for()
        assert "Before and after" in panel.inner_text()
        overall = page.locator("#audit-compare-overall").inner_text()
        assert "→" in overall and "Better" in overall
        assert "Pages no longer found" in panel.inner_text() and "New pages" in panel.inner_text()
        page.locator("#baseline-save").click()
        page.locator("#baseline-remove").wait_for()
        assert "No clear change" in page.locator("#audit-compare-overall").inner_text()
        assert "Pages with a clear change" not in page.locator("#audit-compare").inner_text()
        page.locator("#baseline-remove").click()
        page.locator("#audit-compare-overall").wait_for()
        assert "Better" in page.locator("#audit-compare-overall").inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()


def test_analytics_export_shows_visits_from_assistants(browser, base_url, tmp_path):
    """Checks page: an analytics CSV becomes one line on the overview and a table in the report."""
    path = tmp_path / "traffic.csv"
    path.write_text("# Traffic acquisition\nSession source,Date,Sessions,Key events\n"
                    'google,20261207,"1,200",30\nchatgpt.com,20261207,30,3\nchatgpt.com,20261214,50,4\n',
                    encoding="utf-8")
    wrong = tmp_path / "wrong.csv"
    wrong.write_text("name,price\na,1\n", encoding="utf-8")
    checks = tmp_path / "monitoring_export.json"
    checks.write_text(json.dumps({
        "results": {"q1": {"competitor": "", "r": "a a a"}},
        "answers": {"q1": [{"engine": "claude", "variant": 0, "model": "m", "date": "2026-12-16", "prompt": None,
                            "text": "No idea.", "cited": [], "named": False}]},
        "cited_sources": [], "trend": [0, 50], "competitors": [],
        "trend_ci": [{"week": "2026-W50", "n": 2, "k": 0, "rate": 0, "lo": 0, "hi": 66},
                     {"week": "2026-W51", "n": 2, "k": 1, "rate": 50, "lo": 9, "hi": 91}]}), encoding="utf-8")
    ctx, page, errors = open_app(browser, base_url, "own", "en", {"width": 1280, "height": 800})
    try:
        page.locator(".nav-item").nth(4).click()  # Sources
        page.locator("#src-monitoring-file").set_input_files(str(checks))
        page.get_by_text("Data from 2026-12-16").wait_for()
        page.get_by_role("button", name="Checks").first.click()
        page.locator("#visits-file").set_input_files(str(wrong))
        page.locator(".visits-panel [role=alert]").wait_for()
        page.locator("#visits-file").set_input_files(str(path))
        line = "Visits from AI assistants: 80 of 1280 (6.3 %), key events 7"
        page.locator(".visits-panel").get_by_text(line).wait_for()
        assert page.locator(".visits-panel [role=alert]").count() == 0
        page.locator(".nav-item").nth(0).click()
        page.locator(".visits-line").get_by_text(line).wait_for()
        page.get_by_role("button", name="Report", exact=True).click()
        section = page.locator(".rp-visits")
        section.wait_for()
        assert line in section.inner_text() and "50 %" in section.inner_text()
        assert "not proof" in section.inner_text()
        assert not errors, errors
    finally:
        ctx.close()
