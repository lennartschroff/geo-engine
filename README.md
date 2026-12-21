# GEO Engine

GEO Engine checks whether ChatGPT, Claude and Gemini mention a brand, shows which sources they cite, and helps write content they can quote.

People increasingly ask an AI assistant where they used to ask a search engine ("Which tools can check whether ChatGPT mentions my brand?"), and the companies named in the answer get the lead. GEO Engine is a source-available tool for this kind of generative engine optimization (GEO). It asks the assistants the questions your customers ask, records whether your brand is named or linked, lists the pages they cite, audits your own website and turns verified facts into articles.

**Live demo: https://lennartschroff.github.io/geo-engine/**

The demo uses Contoso AI, an invented company (Contoso is Microsoft's standard placeholder name). On the first screen you can open the demo or set up your own brand. Setup happens in your browser and nothing is uploaded.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/overview-dark.png">
  <img src="docs/img/overview-light.png" alt="Overview of the demo brand Contoso: visibility, links, open gaps and the strongest assistant, plus what stands out in the latest answers">
</picture>

Writing: tick the facts a text may use, see the draft, and check the finished article against them before publishing.

<img src="docs/media/write.gif" alt="Write page of the demo: ticking a fact block updates the draft, then a finished example article and its check before publishing" width="960">

## Features

| Page | What it shows |
|---|---|
| Overview | How often the brand is named on the key questions, per assistant and per topic, and where the biggest gaps are |
| Questions | The tracked prompts (15 key questions checked weekly, more on demand) with a status per assistant: cited with a link, named, or not named. Each result opens the full answer with brand and competitor names highlighted |
| Sources | The domains the assistants cite, whether the brand appears there, and share of voice per topic |
| Impact | The weekly mention rate with a 95% range, so normal run-to-run noise isn't mistaken for a trend |
| Website | An audit of the brand's own site: AI crawler access, structured data, question headings, figures, outdated time phrases |
| Library | Reusable content blocks (key statements, definitions, figures, cases, quotes, FAQs). New blocks can be suggested from pasted text or files |
| Write | Pick a gap, put blocks together into a draft with a live GEO score, turn it into an article and fact-check the result |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/questions-dark.png">
  <img src="docs/img/questions-light.png" alt="Questions page of the demo: each key question with its status in Claude, ChatGPT and Gemini (cited, named or absent) and who is named instead">
</picture>

## Quick start

```bash
git clone https://github.com/lennartschroff/geo-engine.git
cd geo-engine
python3 -m http.server -d app 8000      # then open http://localhost:8000
```

That's all the app needs: plain JavaScript, no framework, no build step. You can also open `app/index.html` straight from disk or host the folder anywhere. After editing anything in `data/`, rebuild the bundle with `python3 scripts/build_web_data.py`.

For real data, open *Monitor → Runs* in the app, paste a key for Gemini (the cheapest), Claude or ChatGPT and click *Check now*. The key stays in your browser and only goes to the provider.

[docs/USAGE.md](docs/USAGE.md) covers the rest: keyboard shortcuts, setting up your own brand, auditing your website, writing articles from blocks, and scheduled monitoring with Python or GitHub Actions. [docs/WEEKLY_CHECKS.md](docs/WEEKLY_CHECKS.md) explains weekly checks in your own copy of the repository.

## How it works

- **No server of its own.** Checks run straight from the browser with the visitor's own API key. The page's Content Security Policy allows exactly the three provider APIs, so it can't send data anywhere else. Scheduled runs use Python and GitHub Actions with the project's keys from `.env` or repository secrets.
- **Python for the rest.** Crawling, scoring and scheduled monitoring are Python scripts.
- **Any brand.** A brand is a handful of JSON files, or the setup screen in the app.
- **English and German.** The interface switches languages, and the tracked questions mix both because real users do.
- **It monitors itself.** Every week GitHub Actions asks Claude, ChatGPT and Gemini 15 real key questions about GEO tools and records whether GEO Engine is named.
- **Model choices are measured.** Cheaper models were tested against the current ones before any switch; the results are in [docs/CASE_STUDY.md](docs/CASE_STUDY.md).

```
data/         demo data (fictional Contoso AI) and monitoring settings, validated against schemas/
targets/      real monitoring targets; targets/geo-engine monitors this project itself
app/          the web app: plain JavaScript, no framework, no build step
scripts/      build_web_data.py     data/*.json -> app/data.js
              audit_crawl.py        crawl a site, record citability signals
              score_pages.py        crawl -> page scores
              audit_findings.py     crawl -> prioritised to-do list
              suggest_topics.py     crawl headings -> topic ideas for the setup screen
              export_monitoring.py  monitoring results -> file the app can load
              extract_text.py       .docx / .pdf -> text for the Library import
monitoring/   run.py                ask the engines, detect mentions, store results in SQLite
```

### The GEO score

A draft gets points for the properties that make text easy for language models to quote:

| Property | Points |
|---|---|
| The answer comes first (key statement or definition) | 20 |
| A figure someone can check | 20 |
| A concrete case | 15 |
| A quote with a named person | 15 |
| An FAQ | 10 |
| The blocks fit the target question (at least 60%) | 10 |
| Between 3 and 7 blocks | 10 |

The weights are a judgement call informed by published GEO research. They're written down so they can be questioned, not because they're proven.

## Approach

AI search condenses what the public web says about a company, so GEO is part of reputation work, not a way to steer machines. GEO Engine doesn't try to game the assistants; it helps make sure they have good reasons to name a company and measures honestly whether that works.

- Measuring is not proving. Trends come with their uncertainty, the scores are called rules of thumb, and "not clear yet" is a valid result.
- The tool works on sourced facts, independent sources and technical access, not on wording that tries to manipulate a model.
- Articles are built from verified facts and checked against them before export. Unknowns stay `[placeholder]`, a person approves every text, and the aim is a few good pages rather than mass-produced AI content.
- What independent sites say about a company carries more weight than what it says about itself, which is why the tool lists the outside sources the assistants rely on.
- The same facts and the same positioning on every channel.

## Built with agents

Work started on 2026-11-16. Most of the day-to-day work is done by Claude agents in GitHub Actions, while I decide what gets built and what gets merged ([docs/AGENTS.md](docs/AGENTS.md)):

- **Build** takes the next approved issue, builds it on a branch, runs every check (Python, JavaScript and browser tests) and opens a pull request.
- **Review** reads every agent pull request against the rules in [CLAUDE.md](CLAUDE.md) and leaves one comment with risks and a recommendation.
- **Conflicts and replies** explain a merge conflict in plain words; I answer in plain words ("passt", "merge", "lass die Tabelle weg") and the agent acts on it.
- **Answer page** runs every Monday after the weekly check and writes a page for a key question where no assistant names GEO Engine yet; the next checks show whether it worked.

`main` only takes pull requests with green checks, and agents never merge. There are about 600 Python and JavaScript tests, plus a browser test that clicks through every page in English and German on desktop and phone; CI runs all of them on every pull request.

This repository is the public core. Further modules live in a private repository and can be shown on request.

## Development

```bash
pip install -r requirements-dev.txt   # requirements.txt plus pytest, ruff, jsonschema
ruff check .
python scripts/validate_data.py       # schemas and cross-file references, incl. targets/
pytest tests/
node --test tests/core.test.js tests/charts.test.js tests/monitor.test.js tests/i18n.test.js
./scripts/check.sh                    # everything CI runs, plus gitleaks if installed
```

CI (`.github/workflows/ci.yml`) runs the same checks on every push and pull request and fails if `app/data.js` is out of date.

## Security

The project's API keys only live in `.env` or repository secrets and are read by local scripts or Actions, never by the web app. Visitors who check from the app use their own keys, which stay in their browser. A gitleaks check runs on every push. Details: [SECURITY.md](SECURITY.md).

## More

- [docs/CASE_STUDY.md](docs/CASE_STUDY.md): the problem, the approach, the scoring rationale and what was learned
- Answer page, written with the tool for its own key question: [How can I check if ChatGPT mentions my brand?](https://lennartschroff.github.io/geo-engine/guides/check-if-chatgpt-mentions-your-brand.html) ([German](https://lennartschroff.github.io/geo-engine/guides/pruefen-ob-chatgpt-deine-marke-nennt.html))
- Answer page: [How do I make my website content citable by AI assistants?](https://lennartschroff.github.io/geo-engine/guides/make-content-citable-by-ai-assistants.html) ([German](https://lennartschroff.github.io/geo-engine/guides/inhalte-zitierfaehig-fuer-ki-assistenten.html))
- Answer page: [How do I measure share of voice in AI answers?](https://lennartschroff.github.io/geo-engine/guides/measure-share-of-voice-in-ai-answers.html) ([German](https://lennartschroff.github.io/geo-engine/guides/share-of-voice-in-ki-antworten-messen.html))
- Answer page: [Is there a self-hosted alternative to AI visibility tracking software?](https://lennartschroff.github.io/geo-engine/guides/self-hosted-ai-visibility-tracking.html) ([German](https://lennartschroff.github.io/geo-engine/guides/ki-sichtbarkeit-selbst-hosten.html))
- [ROADMAP.md](ROADMAP.md) and [TASKS.md](TASKS.md): what's done and what's next

## License

GEO Engine is source-available under the Functional Source License (FSL-1.1-MIT); each version becomes MIT two years after release. The full text is in [LICENSE](LICENSE).

**You may** read and study the code, run it locally, use it internally in your own organisation (for example to check your own brand), use it for non-commercial education and research, modify it, and contribute changes back through pull requests.

**You may not** offer it, or something substantially similar built from it, to others as a competing commercial product or service.

**Earlier versions stay MIT.** Everything up to and including the commit tagged [`last-mit`](https://github.com/lennartschroff/geo-engine/tree/last-mit) was released under the MIT license and remains under it permanently. From 2026-12-14 on, new versions are released under FSL-1.1-MIT, and each one turns into MIT two years after its release.
