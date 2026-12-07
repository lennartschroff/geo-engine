"""List the clients the monitoring workflow checks, as a GitHub Actions matrix.

A private copy of this repository can hold one target.json per client in
clients/ (saved in the app: Checks -> Automatic weekly checks). Each file gets
its own job and its own results artifact, so the clients' data never mixes:

    clients/acme.json      -> artifact "monitoring-results-acme"
    clients/beispiel.json  -> artifact "monitoring-results-beispiel"

Without a clients/ folder (or with an empty one) there is a single default
entry, and the workflow runs exactly as before (target.json in the root, or
the settings' target).

Client files are refused unless the repository is private: on a public
repository anyone signed in to GitHub can download the results artifacts.

    python3 scripts/list_clients.py --repo-private true   ->   clients=[{...}, ...]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT = {"name": "default", "file": "", "artifact": "monitoring-results"}
NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


def clients(root: Path = ROOT, private: bool = False) -> list[dict]:
    folder = root / "clients"
    files = sorted(folder.glob("*.json")) if folder.is_dir() else []
    if not files:
        return [DEFAULT]
    if not private:
        raise ValueError("clients/ holds client setups, but this repository is not private. Results would be "
                         "downloadable by anyone: make the repository private first (docs/CLIENTS.md).")
    out = []
    for f in files:
        name = f.stem.lower()
        if not NAME.match(name):
            raise ValueError(f"{f.name}: use lower-case letters, digits and dashes for client file names, "
                             "for example clients/acme-gmbh.json")
        out.append({"name": name, "file": f.relative_to(root).as_posix(), "artifact": f"monitoring-results-{name}"})
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--repo-private", default="unknown", help="'true' when the repository is private.")
    args = ap.parse_args(argv)
    try:
        found = clients(private=args.repo_private == "true")
    except ValueError as e:
        print(f"::error::{e}", file=sys.stderr)
        return 1
    print("clients=" + json.dumps(found, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
