# Weekly checks for your own brand

The app runs in your browser, so it only checks while you have it open. For a
history over weeks, let GitHub ask your questions on a schedule. You need a
free GitHub account and at least one API key. No server, no terminal.

## 1. Save your setup in the app

Set up your brand in the app, then open **Checks** (or the setup list on the
overview) → **Automatic weekly checks** → **Save setup for GitHub**. This
downloads `target.json`: your brand, topics, competitors and the questions
switched on for checks. It holds no API keys.

## 2. Make your own copy of this repository

On [github.com/lennartschroff/geo-engine](https://github.com/lennartschroff/geo-engine)
click **Use this template → Create a new repository** (or **Fork**). A private
repository works too; a weekly check uses a few minutes of the free Actions
minutes.

## 3. Add `target.json`

In your copy: **Add file → Upload files**, drop `target.json` into the root
folder and commit. Before every check, the workflow unpacks it into
`targets/<your-brand>/` and checks that brand instead of the project's own.
To change questions later, save a new `target.json` in the app and upload it
again. If you split the key questions into a work and a comparison group
(Impact → Proof), the file carries the groups and the start date, so the
weekly results show the comparison too.

## 4. Add your API keys as secrets

**Settings → Secrets and variables → Actions → New repository secret.**

| Secret | Assistant | Cost |
| --- | --- | --- |
| `GEMINI_API_KEY` | Gemini | free tier, from Google AI Studio |
| `ANTHROPIC_API_KEY` | Claude | about 5 cents per question with web search |
| `OPENAI_API_KEY` | ChatGPT | a few cents per question |

An assistant without a secret is skipped. Secrets are encrypted; only the
workflow can read them, and they never appear in the logs or the results.

## 5. Check the settings

`data/monitoring_settings.json` decides how often and with what:

- `schedule.frequency`: `weekly` (default), `biweekly`, `monthly` or `off`.
- `engines`: switch Claude or ChatGPT off here if you added their key for
  something else.
- `variants`: each question is also asked once in other words, which doubles
  the calls. Set `enabled` to `false` to halve the cost.
- `budget.max_usd_per_run`: a check whose estimate is higher stops before
  the first call.

Who answers what adjusts itself: when an assistant gave the same result for a
question four checks in a row (named or not, your site linked or not), it waits
with that question and is asked again within four weeks; as soon as the result
changes, it is asked every week again. Key questions are always asked by every
assistant, so before / after stays comparable. The log line "Settled answers
wait this week" says how many calls that saved.

On top of that you can set by hand (in the app, it travels in `target.json`):

- **How often each assistant is asked** (Checks page, next to a connected
  assistant): every check, once a month (only in the first check of a month,
  days 1 to 7) or off. Use it to save where an assistant matters less for your
  customers; Claude costs about five times as much per question as Gemini.
- **A question's own assistants** (click a question, "Asked"): untick the
  assistants that should not answer it. The plan above still applies.

`scripts/import_target.py` writes the plan to `assistants.json` in the target
folder; `monitoring/run.py` prints how many questions each assistant gets and
estimates the cost from that.

## 6. Start a first check

**Actions** → allow workflows if GitHub asks → **Scheduled monitoring → Run
workflow**. `test` asks one question per assistant (a few cents), `full` asks
every question. After that the check runs on its own.

Every finished run also shows a short summary at the top of its page:
answers and answers with sources per assistant, the estimated cost and a
"Missing" line for an assistant that gave no answer (a run stays green when
one assistant fails, so look here instead of opening the logs).

## 7. See the results in the app

Open a finished run and download **monitoring-results** under *Artifacts*.
In the app: **Automatic weekly checks → Load results** and pick the
downloaded zip as it is (or the `monitoring_export.json` inside it). Each run
adds to the same history, so the trend, the impact page and the sources list
grow week by week.

## 8. If a run fails

A run that ends red (empty credit, rejected key, every assistant down) opens
a GitHub issue labelled `lauf-fehler`, assigned to the owner, so GitHub's
notification reaches you without anyone opening the Actions tab. It names the
client, gives a short German explanation with the likely cause (limit 429,
empty credit, invalid key and which secret to check), the original English
error and a link to the run. While that issue is open, further failures add a
comment instead of a new issue; close it once fixed. No keys or answer texts
are included. A run that stays green with one assistant missing does not
trigger this (see the summary on the run page).

The text is built by `scripts/report_run_failure.py`; try it without GitHub:
`python3 scripts/report_run_failure.py --error "429 rate limit" --dry-run`.

The `lauf-fehler` label is created on the first failure if it is missing.

## 9. Website check (free)

If your setup has a website (the app saves it in `target.json`), the weekly
run also looks at up to 10 pages of it: `scripts/site_audit.py crawl` crawls
them at most once a week, without any assistant and without a key. The export
then carries the page scores and the findings, so **Load results** fills the
Website page as well, and `audit_meta.pages` shows the real page count. No
website in the setup means no crawl. A failed crawl only logs a warning; the
monitoring results are unaffected. Only add a website you own or may audit.
The crawl files stay out of git (`data/crawl-*.json`).

## 10. Lost history and backups

The history (trend, before/after per page) lives in the `monitoring-results`
artifact, which GitHub deletes after 90 days. Each run continues from the
newest one (`scripts/restore_results.py`), also when that run failed for
another client. If it exists but can't be downloaded, the run stops before
asking anything, stores nothing and opens an issue: start it again. When a run finds no previous
database although earlier runs stored one, it no longer starts at zero
silently: the run shows a `::warning::` and a "history lost" line in its
summary. A genuine first run (no earlier artifact ever) stays quiet. The
decision is made by `scripts/restore_history.py` (no API calls, tested in
`tests/test_restore_history.py`).

In the first run of each month, after a successful export, `runs.sqlite` is
also stored as a second artifact `monitoring-backup-YYYY-MM` (with a client
folder: `monitoring-backup-<client>-YYYY-MM`), kept 400 days. Use a private
copy of the repository: artifacts are visible to everyone who can read a
public repository.

**Restore from a backup:** open the run that stored the backup (Actions →
the run → Artifacts), download `monitoring-backup-…` and unzip it. Copy
`runs.sqlite` to `monitoring/runs.sqlite` in a local checkout, run
`python3 scripts/export_monitoring.py` and load the new
`monitoring_export.json` in the app (**Load results**). To let the weekly run
continue from the backup, the file must be in a `monitoring-results` artifact
again; the simplest way is to start the workflow once by hand after the
restore step finds no history, and then merge the old rows locally.
