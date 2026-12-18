"""Tests for scripts/fetch_logo.py (logo from a website, stored as a data URL). No network."""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts import fetch_logo as fl  # noqa: E402

PAGE = """<html><head>
<link rel="icon" href="/small.png" sizes="32x32">
<link rel="icon" href="/big.png" sizes="192x192">
<link rel="apple-touch-icon" href="https://cdn.contoso.example/touch.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization",
"name":"Contoso AI","logo":{"@type":"ImageObject","url":"/brand/logo.svg"}}</script>
<script type="application/ld+json">not json</script>
</head><body></body></html>"""


class Resp:
    def __init__(self, status=200, content=b"", ctype="", text="", url=""):
        self.status_code, self.content, self.text, self.url = status, content, text, url
        self.headers = {"Content-Type": ctype}

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(self.status_code)


def test_candidates_in_order_without_duplicates():
    urls = fl.logo_candidates(PAGE, "https://contoso.example/")
    assert urls == [
        "https://cdn.contoso.example/touch.png",
        "https://contoso.example/brand/logo.svg",
        "https://contoso.example/big.png",
        "https://contoso.example/small.png",
        "https://contoso.example/favicon.ico",
    ]


def test_page_without_hints_falls_back_to_favicon():
    assert fl.logo_candidates("<html></html>", "https://contoso.example/a/") == ["https://contoso.example/favicon.ico"]


def test_data_url_only_for_known_types_within_limit():
    assert fl.to_data_url(b"\x89PNG", "image/png; charset=binary") == "data:image/png;base64,iVBORw=="
    assert fl.to_data_url(b"<svg/>", "image/svg+xml").startswith("data:image/svg+xml;base64,")
    assert fl.to_data_url(b"x", "image/x-icon") is None
    assert fl.to_data_url(b"<html>", "text/html") is None
    assert fl.to_data_url(b"x" * (fl.MAX_BYTES + 1), "image/png") is None
    assert fl.to_data_url(b"", "image/png") is None


def test_fetch_skips_broken_and_wrong_types():
    calls = []
    answers = {
        "https://contoso.example/": Resp(text=PAGE, url="https://contoso.example/"),
        "https://cdn.contoso.example/touch.png": Resp(status=404),
        "https://contoso.example/brand/logo.svg": Resp(content=b"<html>", ctype="text/html"),
        "https://contoso.example/big.png": Resp(content=b"\x89PNG", ctype="image/png"),
    }

    def get(url):
        calls.append(url)
        if url not in answers:
            raise ConnectionError(url)
        return answers[url]

    data, source = fl.fetch_logo("https://contoso.example/", get=get)
    assert source == "https://contoso.example/big.png"
    assert data == "data:image/png;base64,iVBORw=="
    assert "https://contoso.example/small.png" not in calls  # stops at the first usable one


def test_no_usable_logo():
    get = lambda url: Resp(text="<html></html>", url=url) if url.endswith("/") else Resp(status=404)  # noqa: E731
    assert fl.fetch_logo("https://contoso.example/", get=get) == (None, None)


def test_store_in_target_and_brand_files(tmp_path):
    target = tmp_path / "target.json"
    target.write_text(json.dumps({"format": "geo-engine-target/1", "brand": {"name": "Contoso AI"}}))
    fl.store(target, "data:image/png;base64,AAAA")
    assert json.loads(target.read_text())["brand"]["logo"] == "data:image/png;base64,AAAA"
    brand = tmp_path / "brand.json"
    brand.write_text(json.dumps({"name": "Contoso AI"}))
    fl.store(brand, "data:image/png;base64,AAAA")
    assert json.loads(brand.read_text())["logo"] == "data:image/png;base64,AAAA"
