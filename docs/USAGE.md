# Using GEO Engine

The details behind the [README](../README.md): setting it up for your own brand, writing articles from blocks, and running real monitoring.

## Keyboard shortcuts

`Cmd/Ctrl+K` opens search and commands, `g` then a letter jumps to a page (`o` Overview, `q` Questions, `s` Sources, `i` Impact, `w` Website, `r` Write, `l` Library), `j`/`k` and `Enter` step through questions, `/` focuses the filter, `t` switches light and dark mode, `?` lists all shortcuts.

## Audit a website you own

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python scripts/audit_crawl.py --base https://www.example.com --limit 10
python scripts/audit_findings.py     # to-do list    -> output/website/audit_findings.json
python scripts/score_pages.py        # page scores   -> data/page_scores.json
```

Load either result in the app under *Content → Website*.

To see what changed after you improved the site, save a baseline and compare later (changes of up to 3 points count as no clear change):

```bash
python scripts/audit_crawl.py --base https://www.example.com --save-baseline baseline.json
# ...improve the site, then:
python scripts/audit_crawl.py --base https://www.example.com --compare baseline.json
```

In the app, *Website* has the same under "Before and after" (**Save as baseline**; kept in your browser only).


## Set it up for your own brand

No API key is needed until you want real monitoring data.

1. Open the app, choose **My brand**, and enter the name, domain and topics. Topic ideas can come from your own site: run `audit_crawl.py` and `suggest_topics.py`, then load the result in the setup screen.
2. Starter questions are generated from the topics (`scripts/generate_questions.py` does the same for the JSON files). Reword them the way your customers actually ask.
3. Fill the Library with real facts: type them in, or use *Import from your own content* with pasted text or a `.txt`, `.md` or `.html` file. Every suggestion is a sentence from your text, and only what you accept is saved. For Word or PDF, convert first with `python3 scripts/extract_text.py file.docx` (PDF needs `pip install pypdf==6.21.4`).
4. Audit your website as shown above.
5. For real visibility data, see [Real monitoring](#real-monitoring). For checks every week without keeping the app open, follow [WEEKLY_CHECKS.md](WEEKLY_CHECKS.md): save your setup as `target.json`, put it in your own copy of this repository and add your API key as a secret.

## Products and topics

A company often covers several products or topics. The switch in the top bar puts one in focus: every page then shows only its questions, answers, checks, sources and trend. Under *Edit products and topics* each one gets the page that should answer for it and its own competitors; the answers are searched for all of them, the website check always reads the product pages, and a check started in focus asks only that product's questions.

## From blocks to an article

Blocks keep facts precise, but a stack of blocks doesn't read well. Under *Content → Write*:

1. **Compose:** the app arranges the blocks into an article without AI: the question as title, the answer first, then background, figures, an example, the quote and an FAQ. No wording changes.
2. **Write:** with an assistant connected, one click writes the article: Claude Opus (about 5–10 cents), otherwise ChatGPT or Gemini. Without a key, copy the prepared prompt into any AI chat and paste the result back. The brief asks for connected paragraphs, question subheadings and the answer first, and forbids adding facts: what the blocks don't say becomes a `[placeholder]`. The demo has a worked example (*Write → Show the example*).
3. **Check:** the app compares the polished text with the blocks. Numbers (in any format, also spelled out), acronyms, brand and competitor names and quotes must all survive; new numbers or names are flagged as possibly invented; dropped blocks are flagged; readability checks look for an answer up front, short sentences, paragraphs that stand alone, subheadings and a year. Export unlocks once the flags are fixed or you confirm you've checked them. The HTML export carries FAQPage structured data matching the visible FAQ.

## Real monitoring

**Target.** The `target` setting names a folder with `brand.json`, `competitors.json`, `categories.json` and `questions.json`. It is `targets/geo-engine`: this project, with 15 English and German questions about AI visibility and GEO tools, and existing GEO tools as competitors (names only). The demo in `data/` stays fictional.

**Settings** live in `data/monitoring_settings.json`: how often (`off` by default: runs start only by hand; `daily`, `weekly`, `biweekly` and `monthly` run automatically), which questions, runs per question (1), random rephrasings per question (1), engines and models, and a cost cap per run.

**Keys.** Copy `.env.example` to `.env` and add only the engines you want:

| Engine | Variable | Free? |
|---|---|---|
| Claude, with web search | `ANTHROPIC_API_KEY` | no, billed per call |
| ChatGPT, with web search | `OPENAI_API_KEY` | no, needs prepaid credit |
| Gemini | `GEMINI_API_KEY` | only with a key that has no billing account (Google's free quota), and then without cited sources (`grounding: false`); otherwise billed, well under a cent per question |

Engines without a key are skipped, so Gemini alone is the cheapest start.

**On your machine:**

```bash
python3 monitoring/run.py --dry-run      # free, uses recorded test answers
python3 monitoring/run.py                # real calls: shows a cost estimate, stops above the cap
python3 monitoring/run.py --yes          # real calls without the confirmation prompt
python3 scripts/export_monitoring.py     # -> monitoring/monitoring_export.json
python3 monitoring/radar.py collect      # Question Radar: public questions + topic momentum (free)
python3 monitoring/radar.py              # show candidates; `probe --top 5` measures open slots (asks first)
```

**In the app (simplest):** *Monitor → Runs*, paste a key for Gemini (the cheapest), Claude or ChatGPT, click *Check now*. Answers, status, sources and trend show up in the app and stay in that browser.

**From finding to text:** the Overview lists what stands out (groups that never get you named, answers that read your site but name someone else, competitors you are missing). *Write an answer* opens one screen: tick the blocks the text may use, and the connected assistant writes the text next to them, checked against those blocks; facts it can't know are left as placeholders to fill in. *Report* prints everything as a PDF to hand over. Several companies can sit side by side (Settings), each saved as a backup file if needed.

**Radar (looking ahead):** *Monitor → Radar → Scan now* asks the connected assistant for a horizon scan: questions customers will start asking, sorted into *act now*, *prepare* and *watch* on a trend radar, each with its driver of change and a sign that it is starting. *Track* adds one to your checks. See [QUESTION_RADAR.md](QUESTION_RADAR.md).

**On GitHub:** `.github/workflows/monitoring.yml` wakes up daily and only runs when the settings say a run is due. To start one by hand, open *Actions → Scheduled monitoring → Run workflow* (linked from the app's setup under *Automatic weekly checks*) and pick `test` (the first key question once per engine, about $0.05) or `full` (the whole run list). Temporary provider errors (overload, 5xx, timeouts) are retried twice before an engine is skipped for the run. Add the keys under *Settings → Secrets and variables → Actions*. Results are kept as a workflow artifact ("monitoring-results", 90 days) that each run picks up and extends; nothing is committed. On a public repository anyone signed in to GitHub can download those artifacts. GitHub pauses scheduled workflows after 60 days without activity in the repository.

**Which questions:** the 15 key questions, unless the target folder holds a `run_list.json`. Save one in the app (setup → *Automatic weekly checks* → *Save question list*; questions switched on or added there are included), put it in the target folder and commit it; `run.py` then asks exactly those.

**Seeing GitHub results:** download `monitoring_export.json`, open the app, choose *My brand* and load it under setup → *Automatic weekly checks* (or *Load export* on the setup screen).

## Results as CSV

In the report, *CSV for Excel or Sheets* saves every answer as one line: date, ISO week, assistant, model, question, key question, brand named, rank, own site cited, competitors named and cited domains. It opens in Excel, Google Sheets and Looker Studio, so the numbers can go into the dashboard a team already uses. The answer texts stay out; they are in the backup and the report.

## Visits from AI assistants

Shows how many visits to your website come from ChatGPT, Perplexity, Gemini, Claude and Copilot, next to how often the assistants name you.

1. In Google Analytics 4 open *Reports → Acquisition → Traffic acquisition* and choose *Session source* as the dimension.
2. For numbers per week, add *Date* as the second dimension (or *ISO week of ISO year* in an exploration).
3. Show as many rows as possible, since the export holds only the rows on screen, then *Share → Download file → CSV*.
4. In the app, *Checks → Load analytics export (CSV)*.

Files from other tools work when they have a source or referrer column and a sessions or visits column; German headers are read too. The file stays in the browser; only the sums are saved with your company, so they are part of the backup. The overview and the report then show the line. A rise next to a rise in visibility is a correlation, not proof, and visits without a passed-on origin are missing. The sources that count are in `AI_VISIT_SOURCES` in `app/monitor.js`.

## Report as PowerPoint

`scripts/report_pptx.py` turns the results of one brand into a slide deck (16:9, Arial, native charts you can edit). It needs `pip install -r requirements.txt` (python-pptx) and makes no API calls and no network requests.

```bash
# From real monitoring (export first):
python3 scripts/export_monitoring.py --out results/monitoring_export.json
python3 scripts/report_pptx.py --export results/monitoring_export.json --lang en \
    --period "December 2026" --by "Your Name" --out report.pptx

# From checks run in the browser: save a backup in the app (companies menu), then
python3 scripts/report_pptx.py --backup geo-engine-acme-2026-12-01.json --lang de --out bericht.pptx
```

Brand, logo, questions and competitors come from the input. Slides: title, summary, visibility per assistant, trend with its 95% range (one week shows "first measurement"), key questions, competitors named instead, sources and targets, website findings, changes since the previous check, three next steps, method and limits, and an appendix with answer excerpts. A slide whose data is missing is left out, and the method slide says which. The logo must be PNG, JPEG or WebP (SVG is left out).

**Google Slides:** upload the file to Google Drive, then right-click → *Open with → Google Slides*. Google may turn the native charts into pictures, so edit the numbers in PowerPoint or Keynote if you need to change them.

## Publishing the demo

In the repository settings, set *Pages → Source* to *GitHub Actions*. `.github/workflows/pages.yml` then publishes `app/` after every push to `main`.

