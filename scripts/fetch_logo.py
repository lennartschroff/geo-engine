"""Fetch a company's logo from its website and store it with the brand.

The app can't load images from other sites (its Content Security Policy allows
only the three assistant APIs), so the logo is fetched here and stored as a
data URL in the brand. The app then shows it in the sidebar and on the report.

    python3 scripts/fetch_logo.py --website https://www.example.com
    python3 scripts/fetch_logo.py --website https://www.example.com --into target.json

Where it looks, in this order: the icon for phones (apple-touch-icon, square
and made for small sizes), the logo in the Organization structured data, the
largest declared icon, then /favicon.ico. The first image of a known type up
to 300 KB wins. Free: one request for the page plus one per image tried.
Only fetch sites you own or have permission to audit.
"""
from __future__ import annotations

import argparse
import base64
import json
import sys
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urljoin

from bs4 import BeautifulSoup

sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit_crawl import fetch  # noqa: E402

MAX_BYTES = 300 * 1024  # the same limit as the app's logo upload
TYPES = {"image/png", "image/jpeg", "image/webp", "image/svg+xml"}
DATA_URL_PREFIX = "data:image/"


def _icon_size(link) -> int:
    """Largest edge from a sizes attribute like "192x192"; 0 if unknown."""
    best = 0
    for part in str(link.get("sizes") or "").lower().split():
        w, _, h = part.partition("x")
        if w.isdigit() and h.isdigit():
            best = max(best, int(w), int(h))
    return best


def _schema_logos(soup: BeautifulSoup) -> list[str]:
    """Logo URLs from JSON-LD blocks of an organization type."""
    out: list[str] = []

    def walk(node):
        if isinstance(node, list):
            for n in node:
                walk(n)
        elif isinstance(node, dict):
            types = node.get("@type")
            types = types if isinstance(types, list) else [types]
            if any(t in ("Organization", "Corporation", "LocalBusiness") for t in types):
                logo = node.get("logo")
                if isinstance(logo, dict):
                    logo = logo.get("url") or logo.get("contentUrl")
                if isinstance(logo, str) and logo.strip():
                    out.append(logo.strip())
            for v in node.values():
                if isinstance(v, dict | list):
                    walk(v)

    for tag in soup.find_all("script", type="application/ld+json"):
        try:
            walk(json.loads(tag.string or ""))
        except ValueError:
            continue
    return out


def logo_candidates(html: str, base_url: str) -> list[str]:
    """Absolute URLs worth trying, best first, without duplicates."""
    soup = BeautifulSoup(html or "", "html.parser")
    links = soup.find_all("link")
    rels = lambda link: {r.lower() for r in link.get("rel", [])}  # noqa: E731
    touch = [link for link in links if "apple-touch-icon" in rels(link) and link.get("href")]
    icons = sorted((link for link in links if "icon" in rels(link) and link.get("href")), key=_icon_size, reverse=True)
    found = [t["href"] for t in touch] + _schema_logos(soup) + [i["href"] for i in icons] + ["/favicon.ico"]
    seen: set[str] = set()
    out = []
    for url in found:
        absolute = urljoin(base_url, url)
        if absolute.startswith(("http://", "https://")) and absolute not in seen:
            seen.add(absolute)
            out.append(absolute)
    return out


def to_data_url(content: bytes, content_type: str) -> str | None:
    """A data URL for an image of a known type within the size limit, else None."""
    kind = (content_type or "").split(";")[0].strip().lower()
    if kind == "image/x-icon" or kind == "image/vnd.microsoft.icon" or kind not in TYPES:
        return None
    if not content or len(content) > MAX_BYTES:
        return None
    return f"data:{kind};base64," + base64.b64encode(content).decode("ascii")


def fetch_logo(website: str, get: Callable = fetch) -> tuple[str | None, str | None]:
    """(data URL, source URL) of the first usable logo, or (None, None)."""
    page = get(website)
    page.raise_for_status()
    for url in logo_candidates(page.text, page.url or website):
        try:
            r = get(url)
        except Exception:  # one broken image shouldn't stop the others
            continue
        if r.status_code != 200:
            continue
        data = to_data_url(r.content, r.headers.get("Content-Type", ""))
        if data:
            return data, url
    return None, None


def store(path: Path, data_url: str) -> None:
    """Write the logo into a target.json (key "brand") or a brand.json."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    brand = doc["brand"] if isinstance(doc.get("brand"), dict) else doc
    brand["logo"] = data_url
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--website", required=True, help="e.g. https://www.example.com")
    ap.add_argument("--into", type=Path, help="target.json or brand.json to store the logo in (brand.logo)")
    args = ap.parse_args()
    website = args.website if args.website.startswith(("http://", "https://")) else "https://" + args.website
    data_url, source = fetch_logo(website)
    if not data_url:
        print("No usable logo found (PNG, JPEG, WebP or SVG up to 300 KB). Set one in the app instead.")
        return 1
    print(f"Logo: {source} ({len(data_url) // 1024} KB as a data URL)")
    if args.into:
        store(args.into, data_url)
        print(f"Stored in {args.into} (brand.logo).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
