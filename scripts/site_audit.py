"""Free website check for the weekly run: crawl the brand's site, score the
pages and list findings, with no AI calls and no API key.

Two steps, both used by the monitoring workflow:

    python scripts/site_audit.py crawl     # crawl the site from the target's brand.json "website"
    python scripts/export_monitoring.py    # puts the newest crawl into the export

`crawl` does nothing (exit 0) when the target has no `website`, when the
newest crawl in data/ is under 7 days old, or when the crawl fails: a website
problem must never fail the monitoring job. Crawl files stay git-ignored
(data/crawl-*.json, data/site-checks-*.json); only the export carries the
summary (audit_meta, site_audit).

Only crawl sites you own or have permission to audit.
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from audit_findings import build_findings  # noqa: E402
from score_pages import score_page  # noqa: E402

CRAWL_LIMIT = 10
MAX_AGE_DAYS = 7
DATE_IN_NAME = re.compile(r"-(\d{4}-\d{2}-\d{2})\.json$")


def normalize_website(value) -> str | None:
    """'example.com' -> 'https://example.com'; None for anything that is not a plain http(s) site."""
    text = str(value or "").strip()
    if not text:
        return None
    if "://" not in text:
        if re.match(r"[a-z][a-z0-9+.-]*:(?!\d)", text, re.I):  # javascript:, mailto: ...
            return None
        text = "https://" + text
    parts = urlsplit(text)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        return None
    return f"{parts.scheme}://{parts.netloc}"


def newest_file(folder: Path, pattern: str) -> Path | None:
    found = sorted(folder.glob(pattern))
    return found[-1] if found else None


def file_date(path: Path) -> datetime.date | None:
    m = DATE_IN_NAME.search(path.name)
    try:
        return datetime.date.fromisoformat(m.group(1)) if m else None
    except ValueError:
        return None


def crawl_is_fresh(folder: Path, today: datetime.date, max_age_days: int = MAX_AGE_DAYS) -> bool:
    path = newest_file(folder, "crawl-*.json")
    day = file_date(path) if path else None
    return day is not None and (today - day).days < max_age_days


def build_site_audit(pages: list[dict], checks: dict | None, brand_short: str, today: datetime.date) -> dict:
    """Page scores (page_scores.json shape) and findings (audit_actions.json shape) of one crawl."""
    scored = [s for s in (score_page(p, brand_short) for p in pages) if s is not None]
    scored.sort(key=lambda s: s["score"])
    return {"pages": scored, "findings": build_findings(pages, checks, today)}


def load_site_audit(folder: Path, brand_short: str, crawl: str | None = None, checks: str | None = None,
                    today: datetime.date | None = None) -> tuple[dict, dict] | None:
    """(site_audit, audit_meta fields) from the newest crawl in `folder`, or None without a usable crawl."""
    crawl_path = Path(crawl) if crawl else newest_file(folder, "crawl-*.json")
    if not crawl_path or not crawl_path.exists():
        return None
    try:
        pages = json.loads(crawl_path.read_text(encoding="utf-8"))
        checks_path = Path(checks) if checks else newest_file(folder, "site-checks-*.json")
        have_checks = checks_path and checks_path.exists()
        site_checks = json.loads(checks_path.read_text(encoding="utf-8")) if have_checks else None
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(pages, list):
        return None
    day = file_date(crawl_path) or today or datetime.date.today()
    audit = build_site_audit(pages, site_checks, brand_short, day)
    if not audit["pages"]:
        return None
    return audit, {"date": day.isoformat(), "pages": len(audit["pages"]), "posts": 0, "source": "crawl"}


def cmd_crawl(args) -> int:
    settings = json.loads((ROOT / "data" / "monitoring_settings.json").read_text(encoding="utf-8"))
    target = ROOT / (args.target or settings.get("target", "data"))
    brand = json.loads((target / "brand.json").read_text(encoding="utf-8"))
    site = normalize_website(brand.get("website"))
    if not site:
        print("No website in the brand setup: skipping the website check.")
        return 0
    folder = Path(args.data_dir)
    if crawl_is_fresh(folder, datetime.date.today()):
        print(f"The last crawl is under {MAX_AGE_DAYS} days old: skipping the website check.")
        return 0
    try:
        done = subprocess.run([sys.executable, str(ROOT / "scripts" / "audit_crawl.py"), "--base", site,
                               "--limit", str(CRAWL_LIMIT)], check=False, timeout=600)
        code = done.returncode
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"::warning::Website check failed: {e}")
        return 0
    if code != 0:
        print("::warning::Website check failed; monitoring results are unaffected.")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("crawl", help="Crawl the target's website (free) unless the last crawl is recent")
    c.add_argument("--target", help="Folder with brand.json. Default: the settings' target.")
    c.add_argument("--data-dir", default=str(ROOT / "data"))
    args = ap.parse_args(argv)
    return cmd_crawl(args)


if __name__ == "__main__":
    sys.exit(main())
