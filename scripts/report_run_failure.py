"""Tell the owner when the scheduled monitoring run fails.

The workflow (.github/workflows/monitoring.yml) calls this in a last step
with `if: failure()`. It opens a GitHub issue (label `lauf-fehler`, assigned
to the owner) with the failing client, a plain German summary, the original
English error and a link to the run. If an open issue with that label exists,
it adds a comment instead, so daily retries make no duplicates.

The error comes from --error, the ERROR_MESSAGE environment variable, or the
last `::error` line of a log file (--log). Secrets and long texts are cut
before anything is printed or sent. Uses the `gh` CLI (GH_TOKEN).

    python3 scripts/report_run_failure.py --client acme --run-url URL --log run.log
    python3 scripts/report_run_failure.py --error "429 rate limit" --dry-run
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import subprocess
import sys

LABEL = "lauf-fehler"
MAX_ERROR = 500

RATE_LIMIT_HINT = ("Der Anbieter hat zu viele Anfragen abgelehnt (429). Meist reicht ein neuer Start nach einigen "
                   "Minuten; bei Gemini Free Tier hilft weniger Fragen pro Lauf oder ein bezahlter Schlüssel.")

# (name, regex patterns searched in the lowercased error, German hint). First match wins.
# Gemini's free-tier 429 also says "exceeded your current quota ... billing", so
# RESOURCE_EXHAUSTED is checked before the credit patterns. Status codes match only
# as whole numbers, so an amount like "$4012" is not read as a 401.
CAUSES = [
    ("history", ("previous results:",),
     "Die bisherigen Ergebnisse ließen sich nicht laden. Deshalb wurde nichts gefragt, nichts bezahlt und nichts "
     "überschrieben. Meist reicht es, den Lauf neu zu starten."),
    ("rate limit", (r"resource_exhausted",), RATE_LIMIT_HINT),
    ("empty credit", ("credit balance", "insufficient_quota", "insufficient quota", "billing",
                       "exceeded your current quota", "payment required"),
     "Das Guthaben beim Anbieter ist leer oder das Limit erreicht. Guthaben aufladen "
     "(Anthropic Console, OpenAI Billing) und den Lauf per Hand neu starten."),
    ("invalid key", ("invalid x-api-key", "invalid api key", "incorrect api key", "api key not valid",
                     "authentication", "unauthorized", r"\b401\b", "permission_denied", r"\b403\b"),
     "Der API-Schlüssel wird abgelehnt. Unter Settings → Secrets and variables → Actions "
     "ANTHROPIC_API_KEY, OPENAI_API_KEY und GEMINI_API_KEY prüfen und den betroffenen Schlüssel neu eintragen."),
    ("rate limit", (r"\b429\b", "rate limit", "rate_limit", "too many requests"), RATE_LIMIT_HINT),
    ("no key", ("none of the enabled engines has an api key", "no engines left"),
     "Für keinen aktivierten Assistenten ist ein Schlüssel hinterlegt. Mindestens ein Secret "
     "(ANTHROPIC_API_KEY, OPENAI_API_KEY oder GEMINI_API_KEY) eintragen."),
    ("all engines failed", ("every engine failed",),
     "Alle Assistenten sind ausgefallen. Die Warnungen im Log nennen den Grund je Assistent "
     "(Guthaben, Schlüssel oder Limit)."),
    ("budget", ("exceeds", "budget"),
     "Die geschätzten Kosten liegen über dem Limit in data/monitoring_settings.json. "
     "Limit oder Umfang des Laufs anpassen."),
]
UNKNOWN_HINT = "Die Ursache ist nicht bekannt. Bitte das Log des Laufs öffnen."

SECRET = re.compile(
    r"(sk-[A-Za-z0-9_\-]{8,}|AIza[0-9A-Za-z_\-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}"
    r"|Bearer\s+\S+|(?:api[_-]?key|x-api-key|token|secret)\s*[:=]\s*\S+)", re.I)


def redact(text: str) -> str:
    """Remove secret-looking values and cut the text to a safe length."""
    text = SECRET.sub("[redacted]", " ".join(text.split()))
    return text if len(text) <= MAX_ERROR else text[:MAX_ERROR] + " …"


def error_from_log(path: str) -> str:
    """The message of the last ::error line in a log file ('' if none)."""
    found = ""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                m = re.search(r"::error[^:]*::(.*)", line)
                if m:
                    found = m.group(1)
    except OSError:
        pass
    return found


def classify(error: str) -> tuple[str, str]:
    low = error.lower()
    for name, needles, hint in CAUSES:
        if any(re.search(n, low) for n in needles):
            return name, hint
    return "unknown", UNKNOWN_HINT


def build_issue(client: str, error: str, run_url: str, today: str) -> tuple[str, str]:
    """Title and body of the issue (German summary, original English error)."""
    error = redact(error) if error else ""
    _, hint = classify(error)
    who = client or "default"
    body = (
        f"Der Wochenlauf ist fehlgeschlagen.\n\n"
        f"- **Kunde:** {who}\n"
        f"- **Lauf:** {run_url or '[unbekannt]'}\n\n"
        f"**Was tun:** {hint}\n\n"
        f"**Originalmeldung (englisch):**\n```\n{error or '(keine Meldung im Log gefunden)'}\n```\n\n"
        f"Ein ausgefallener Lauf hinterlässt eine Lücke im Wochenverlauf. Nach der Behebung den Lauf "
        f"unter Actions → Scheduled monitoring → Run workflow neu starten. "
        f"Dieses Issue schließen, wenn es erledigt ist.\n"
    )
    return f"Wochenlauf fehlgeschlagen {today}", body


def _gh(args: list[str]) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def find_open_issue(gh=_gh) -> int | None:
    out = gh(["issue", "list", "--label", LABEL, "--state", "open", "--json", "number", "--limit", "1"])
    items = json.loads(out or "[]")
    return items[0]["number"] if items else None


def report(title: str, body: str, gh=_gh) -> str:
    """Comment on the open failure issue, or open a new one. Returns what it did."""
    number = find_open_issue(gh)
    if number is not None:
        gh(["issue", "comment", str(number), "--body", f"**{title}**\n\n{body}"])
        return f"comment on #{number}"
    # A copy of the repository has neither the label nor this owner: create the
    # label if missing and assign whoever owns the repository the run is in.
    gh(["label", "create", LABEL, "--color", "d93f0b", "--description", "The weekly run failed", "--force"])
    args = ["issue", "create", "--title", title, "--body", body, "--label", LABEL]
    owner = os.environ.get("GITHUB_REPOSITORY_OWNER", "")
    if owner:
        args += ["--assignee", owner]
    gh(args)
    return "new issue"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--client", default=os.environ.get("CLIENT_NAME", ""))
    p.add_argument("--error", default=os.environ.get("ERROR_MESSAGE", ""))
    p.add_argument("--log", default="", help="log file; its last ::error line is used if --error is empty")
    p.add_argument("--run-url", default=os.environ.get("RUN_URL", ""))
    p.add_argument("--dry-run", action="store_true", help="print the issue text, don't call GitHub")
    args = p.parse_args(argv)
    error = args.error or (error_from_log(args.log) if args.log else "")
    today = datetime.date.today().isoformat()
    title, body = build_issue(args.client, error, args.run_url, today)
    if args.dry_run:
        print(f"{title}\n\n{body}")
        return 0
    try:
        print("Reported:", report(title, body))
    except (subprocess.CalledProcessError, OSError) as e:
        print(f"Could not report the failure: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
