"""The app is installable: manifest, icons, service worker, and an unchanged CSP."""
import json
import re
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "app"
HTML = (APP / "index.html").read_text(encoding="utf-8")


def test_manifest_is_valid_and_linked():
    assert '<link rel="manifest" href="manifest.webmanifest">' in HTML
    m = json.loads((APP / "manifest.webmanifest").read_text(encoding="utf-8"))
    assert m["name"] and m["short_name"]
    assert m["display"] == "standalone"
    assert m["start_url"] and m["scope"]
    assert m["theme_color"] and m["background_color"]
    assert m["icons"]
    for icon in m["icons"]:
        assert (APP / icon["src"]).is_file()
    assert {"any", "maskable"} <= {i["purpose"] for i in m["icons"]}


def test_theme_colours_for_light_and_dark():
    assert 'name="theme-color"' in HTML
    assert "prefers-color-scheme: light" in HTML and "prefers-color-scheme: dark" in HTML


def test_csp_has_no_new_hosts():
    csp = re.search(r'Content-Security-Policy" content="([^"]+)"', HTML).group(1)
    connect = re.search(r"connect-src ([^;]+)", csp).group(1).split()
    assert sorted(connect) == sorted([
        "https://api.anthropic.com", "https://generativelanguage.googleapis.com", "https://api.openai.com"])
    # worker and manifest fall back to default-src 'self'; nothing to widen
    assert "worker-src" not in csp and "manifest-src" not in csp
    assert "default-src 'self'" in csp


def test_service_worker_caches_only_the_shell():
    sw = (APP / "sw.js").read_text(encoding="utf-8")
    assert "self.location.origin" in sw and "req.method !== 'GET'" in sw
    shell = re.search(r"const SHELL = \[(.*?)\];", sw, re.S).group(1)
    for name in re.findall(r"'([^']+)'", shell):
        if name != "./":
            assert (APP / name).is_file(), name
    for script in re.findall(r'<script src="([^"]+)"', HTML):
        assert script in shell
    assert 'src="pwa.js"' in HTML
