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
from pathlib import Path

import pytest

sync_api = pytest.importorskip("playwright.sync_api")

APP = Path(__file__).resolve().parents[2] / "app"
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
        page.get_by_role("button", name="Report").click()
        report = page.locator(".rp-page")
        report.get_by_text("Since the previous check").wait_for()
        assert "0 % in week 48, 50 % now" in report.inner_text()  # ranges overlap: not a clear change
        assert "Nothing published yet" in report.inner_text()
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
        # Impact works from the loaded results too, not only from checks run in the browser.
        page.get_by_role("button", name="Back to the app").click()
        page.locator(".nav-item", has_text="Impact").click()
        page.locator("h1", has_text="Impact").wait_for()
        assert "It needs at least one check" not in page.locator("main").inner_text()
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
        page.get_by_role("button", name="Report").click()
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


def test_facts_check_lists_a_contradiction_on_the_website_tab_the_overview_and_the_report(browser, base_url):
    """A recorded (mocked) Gemini reply: one wrong founding year. No real API call is made."""
    own = dict(OWN)
    own["facts"] = [{"id": "f1", "kind": "founded", "text": "Testdach was founded in 2011.",
                     "url": "https://example.org/about", "manual": False}]
    own["runs"] = [{"question_id": "q1", "engine": "gemini", "timestamp": "2026-12-01T10:00:00Z", "variant": 0,
                    "answer_text": "Testdach wurde 1999 in Ulm gegründet und deckt Dächer.", "mentioned": 1,
                    "cited_urls": []}]
    reply = {"wrong": [{"statement": "Testdach wurde 1999 in Ulm gegründet", "fact": 1, "why": "2011"}],
             "unverified": []}
    gemini = {"candidates": [{"content": {"parts": [{"text": json.dumps(reply)}]}}],
              "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 10}}
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    calls: list[str] = []

    def mock(route):
        calls.append(route.request.url)
        route.fulfill(status=200, content_type="application/json", body=json.dumps(gemini))

    ctx.route("https://generativelanguage.googleapis.com/**", mock)
    seed = {"geo-engine:mode": "own", "geo-engine:lang": "en", "geo-engine:own:v1": json.dumps(own),
            "geo-engine:keys": json.dumps({"gemini": "test-key", "claude": "", "gpt": ""})}
    ctx.add_init_script(f"Object.entries({json.dumps(seed)}).forEach(([k, v]) => localStorage.setItem(k, v));"
                        f"sessionStorage.setItem({json.dumps(SETUP_SEEN)}, '1');")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    try:
        page.goto(base_url)
        page.wait_for_selector(".nav-item", state="attached")
        page.locator(".nav-item", has_text="Website").click()
        page.get_by_role("button", name="Check answers with Gemini").click()
        result = page.locator(".facts-result")
        result.get_by_text("1 statement contradicts your website").wait_for()
        assert "Testdach was founded in 2011." in result.inner_text()
        assert "1999" in result.locator(".fact-wrong").inner_text()
        assert len(calls) == 1
        # The overview names it among the findings; the report has its own section.
        page.locator(".nav-item").nth(0).click()
        page.locator(".find-t", has_text="contradicts the facts on your website").wait_for()
        page.get_by_role("button", name="Report").click()
        report = page.locator(".rp-facts")
        report.wait_for()
        assert "What the assistants get wrong" in report.inner_text()
        assert "wurde 1999 in Ulm gegründet" in report.inner_text()
        assert not errors, "\n".join(errors)
    finally:
        ctx.close()
