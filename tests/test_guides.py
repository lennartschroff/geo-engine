"""Answer pages: visits are counted by our own script only, and the app counts nothing."""
import re
from pathlib import Path

import pytest

APP = Path(__file__).resolve().parents[1] / "app"
COUNTER = "https://lennarts.goatcounter.com"
GUIDES = sorted((APP / "guides").glob("*.html"))


def test_guides_exist():
    assert GUIDES


@pytest.mark.parametrize("page", GUIDES, ids=lambda p: p.stem)
def test_guide_counts_without_third_party_code(page):
    html = page.read_text(encoding="utf-8")
    csp = re.search(r'Content-Security-Policy" content="([^"]+)"', html).group(1)
    rules = {d.split()[0]: d.split()[1:] for d in csp.split(";")}
    # Same origin as the app and its stored API keys: no foreign script, ever.
    assert rules["script-src"] == ["'self'"]
    assert rules["default-src"] == ["'self'"] and "connect-src" not in rules
    assert rules["img-src"] == ["'self'", "data:", COUNTER]
    assert re.findall(r'<script[^>]*\ssrc="([^"]+)"', html) == ["count.js"]
    footer = re.search(r"<footer>(.*?)</footer>", html, re.S).group(1)
    assert "GoatCounter" in footer and re.search(r"IP.[Aa]d", footer)  # says what is sent


def test_counter_reads_no_app_data():
    js = (APP / "guides" / "count.js").read_text(encoding="utf-8")
    assert re.findall(r"localStorage\.\w+\(([^)]*)\)", js) == ["'skipgc'"]
    assert set(re.findall(r"https://[\w.-]+", js)) == {COUNTER}


def test_app_counts_nothing():
    for name in ("index.html", "app.js", "sw.js", "pwa.js"):
        assert "goatcounter" not in (APP / name).read_text(encoding="utf-8").lower()
