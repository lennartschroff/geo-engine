# Checking several clients

For an agency or consultant: one private repository runs the checks for every
client, each with its own questions, results and history.

## 1. Make a private copy

Create a **private** repository from this one (*Use this template*, then choose
*Private*). The workflow refuses client files in a public repository, because
anyone signed in to GitHub could download the results there.

In the copy, delete the `/clients/` line at the end of `.gitignore`.

## 2. One file per client

Set up each client in the app and save its setup (**Checks → Automatic weekly
checks → Save setup for GitHub**). Put the files into `clients/`, one per
client, named with lower-case letters, digits and dashes:

```
clients/acme.json
clients/beispiel-gmbh.json
```

### Create a client file

Without the app, one command makes the file, with about 15 starter questions
from templates (no assistant calls, no cost):

```
python3 scripts/new_client.py --name "Contoso AI" --website contoso.example \
    --alias Contoso --competitor Fabrikam --topic "AI agents" --topic "RAG"
```

It writes `clients/contoso-ai.json` (the name as lower-case letters, digits and
dashes; `--out` changes the path, `--force` overwrites an existing file) and
then prints the result of the check below. The questions never contain the
brand name, mix use case, alternative, constraint and cost questions, and
follow the language of the website's country code (`--lang en|de|both`
overrides it). Anything you leave out, such as `--topic`, stays
`[placeholder]`: fill it in before the first paid run, and rewrite the
templated questions to match how the client's customers ask.

### Check a file before the first paid run

```
python3 scripts/check_client.py clients/acme.json   # or no argument: all of clients/*.json
```

The check is free and offline (no API calls, nothing written). It lists all
hard errors at once (exit code 1), then warnings: no brand aliases, no website
domain, fewer than 5 questions in the weekly run, questions containing the
brand name, duplicate or nearly identical questions, no competitors, and no
question in the main language of the brand's domain. It also prints the
expected cost of one weekly run and the secrets that run needs
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, depending on the
assistants enabled in `data/monitoring_settings.json`).

## 3. Keys and settings

Add the API keys as repository secrets, as in [WEEKLY_CHECKS.md](WEEKLY_CHECKS.md).
`data/monitoring_settings.json` sets the cadence, the assistants and the budget
for every client; the caps (`max_usd_per_run`, `max_calls_per_run`) apply per
client, so 20 clients can cost up to 20 times the cap.

## 4. Results

Each client gets its own job in the run and its own artifact,
`monitoring-results-<client>`, which the next run picks up and extends. Load
the zip in the app (**Sources → Load monitoring results**), with that client's
setup open. A client file that fails shows as a red job; the other clients
still run.

Without a `clients/` folder the workflow runs once, as described in
[WEEKLY_CHECKS.md](WEEKLY_CHECKS.md).

## 5. One table for all clients

After the last client job, a final job `summary` downloads every
`monitoring-results-*` artifact and writes one table into the run's summary
page: one row per client with the brand, the week of the last check, the share
of answers naming the brand (cited and mentioned; overall and per assistant),
the change against the previous check, the top competitor, the number of
answers and the estimated cost of the last check, and a flag when there was no
new check this week. The change uses the same rule as the app: when the 95%
ranges overlap it reads "≈ … · not clear yet". A client whose job failed shows
as "run failed"; the summary job itself never fails because of it. The cost is
the planning estimate of `monitoring/run.py`, not a bill.

To build the table by hand from downloaded artifacts (one folder per client):

```
python3 scripts/clients_summary.py results/ --expected acme,beispiel-gmbh
```
