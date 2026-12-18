"""Tell a first run from a lost history, and name the monthly backup.

The weekly run (.github/workflows/monitoring.yml) restores last week's
database from a GitHub artifact. Artifacts expire after 90 days, so a gap or
a deleted artifact used to reset the history without a word. This script
reads the list of artifacts the repository has ever stored under the client's
name (expired ones are listed too) and says which case applies:

  first  -- no such artifact ever existed: a genuine first run
  found  -- the previous database was restored
  lost   -- earlier runs stored results, but none can be downloaded now

It never calls an assistant and never fails the run; the workflow only reads
its output. It also decides whether this run is the first of a month that has
no backup yet (artifact `monitoring-backup-YYYY-MM`, kept 400 days).

    gh api --paginate "repos/OWNER/REPO/actions/artifacts?name=monitoring-results" > artifacts.json
    python3 scripts/restore_history.py --artifacts artifacts.json --restored no
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import sys

RESULTS_PREFIX = "monitoring-results"
BACKUP_PREFIX = "monitoring-backup"


def parse_artifacts(text: str) -> list[dict]:
    """Artifact dicts from `gh api --paginate` output (one JSON object per page, or a bare list)."""
    decoder = json.JSONDecoder()
    items, pos, text = [], 0, text.strip()
    while pos < len(text):
        value, end = decoder.raw_decode(text, pos)
        pos = end
        while pos < len(text) and text[pos].isspace():
            pos += 1
        if isinstance(value, dict):
            items.extend(value.get("artifacts", []))
        elif isinstance(value, list):
            items.extend(value)
    return items


def backup_name(results: str, month: str) -> str:
    """`monitoring-results[-client]` + `2026-12` -> `monitoring-backup[-client]-2026-12`."""
    rest = results[len(RESULTS_PREFIX):] if results.startswith(RESULTS_PREFIX) else "-" + results
    return f"{BACKUP_PREFIX}{rest}-{month}"


def classify(artifacts: list[dict], results: str, restored: bool) -> str:
    """'found', 'first' or 'lost' (see the module docstring)."""
    if restored:
        return "found"
    earlier = [a for a in artifacts if a.get("name") == results]
    return "lost" if earlier else "first"


def backup_due(artifacts: list[dict], results: str, month: str) -> bool:
    """True when no live backup for this client exists yet for `month` (YYYY-MM)."""
    name = backup_name(results, month)
    return not any(a.get("name") == name and not a.get("expired") for a in artifacts)


def lost_message(artifacts: list[dict], results: str, month: str) -> str:
    newest = max((a.get("created_at") or "" for a in artifacts if a.get("name") == results), default="")
    since = f" The newest one was stored {newest[:10]}." if newest else ""
    backups = sorted(a["name"] for a in artifacts
                     if str(a.get("name", "")).startswith(backup_name(results, "")) and not a.get("expired"))
    hint = (f" A backup exists ({backups[-1]}): see docs/WEEKLY_CHECKS.md, 'Restore from a backup'."
            if backups else " No backup artifact is left either.")
    return (f"The history of '{results}' is lost: earlier runs stored results, but none can be "
            f"downloaded (expired after 90 days or deleted).{since} This run starts a new history, so the trend "
            f"restarts at zero.{hint}")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--artifacts", required=True, help="file with the artifact list from the GitHub API")
    p.add_argument("--results", default=os.environ.get("RESULTS", RESULTS_PREFIX))
    p.add_argument("--restored", choices=("yes", "no"), required=True)
    p.add_argument("--month", default=datetime.datetime.now(datetime.UTC).strftime("%Y-%m"))
    a = p.parse_args(argv)
    try:
        with open(a.artifacts, encoding="utf-8") as f:
            artifacts = parse_artifacts(f.read())
    except (OSError, ValueError):
        artifacts = []  # no list: behave like before, never stop the paid run
    status = classify(artifacts, a.results, a.restored == "yes")
    print(f"history={status}")
    print(f"backup_due={'true' if backup_due(artifacts, a.results, a.month) else 'false'}")
    print(f"backup_name={backup_name(a.results, a.month)}")
    if status == "lost":
        msg = lost_message(artifacts, a.results, a.month)
        print(f"::warning::{msg}", file=sys.stderr)
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary:
            with open(summary, "a", encoding="utf-8") as f:
                f.write(f"### Warning: history lost\n\n{msg}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
