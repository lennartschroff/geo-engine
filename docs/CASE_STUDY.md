# GEO Engine: case study

## The problem

People increasingly ask ChatGPT, Claude and Gemini questions that used to go to a
search engine: "which tools can do X", "how do I do Y". For a brand, that answer is
the new search results page. No analytics stack shows whether a brand is in it. You
have to ask the assistants, record whether they name and link the brand, and find out
why: which sources they lean on, and whether the brand's own content gives them
anything to quote.

GEO Engine is a working tool for that loop: **monitor → find the gap → close it with
content built to be cited → measure again.** Work started on 2026-11-16.

## Approach

**No backend.** The app is a static page in plain JavaScript, with no framework and
no build step. Checks run straight from the browser with the visitor's own API key,
which stays in their browser and goes only to its provider. The page's Content
Security Policy allows exactly three hosts (`api.anthropic.com`,
`generativelanguage.googleapis.com`, `api.openai.com`), so the page cannot send data
anywhere else. Scheduled runs use Python and GitHub Actions with keys from repository
secrets. There are no accounts and no server costs.

**It monitors itself.** The real target `targets/geo-engine` holds 15 key questions in
English and German about AI visibility and GEO tools. Every Monday GitHub Actions asks
them in Claude, ChatGPT and Gemini, with web search, and records whether GEO Engine is
cited, named or absent, who is named instead and which sources are cited. A weekly run
costs about $1.85, with a hard cap per run. For a key question where no assistant names
the project yet, the tool writes an answer page, published on the project's GitHub
Pages site; the following checks show whether it changed anything.

**Content from verified facts only.** Articles are assembled from a library of
reusable blocks (statements, definitions, figures, cases, quotes, FAQs). An assistant
turns them into prose under a brief that forbids new facts; anything the blocks don't
say becomes a `[placeholder]`. A fact check then compares the result with the blocks:
numbers, names and quotes must survive, and new ones are flagged as possibly invented.
Writing briefs are only changed with an evaluation script run before and after
(`scripts/eval_writing.js`).

**Heuristics stated as heuristics.** The GEO score (0–100) grades a draft on
properties that make text easy to quote. Its weights are a judgement call informed by
published GEO research, written down so they can be argued with. The website audit's
page scores are documented the same way.

## Measured, not assumed: choosing the models

Cheaper models were tested against the current ones on the same questions before
any switch (2026-12-07, about $0.40 in total):

| Comparison | Result | Decision |
|---|---|---|
| Monitoring: Claude Haiku instead of Sonnet (15 key questions) | Haiku named 6 competitors where Sonnet named 13, ran no search on 2 questions, and shared only 18% of cited sources with Sonnet, less than Sonnet shares with itself two weeks apart (35%) | Stay on Sonnet: the cheaper model measures a thinner answer than people get |
| Writing: Sonnet instead of Opus (4 articles, EN and DE) | Sonnet wrote 2.25 unbacked statements per article, Opus 0; Sonnet also rated lower on flow, usefulness and concision | Stay on Opus for writing |
| ChatGPT: gpt-5-mini vs gpt-6.2-sol (15 key questions) | mini searched in 5 of 15 answers and named 1 competitor; gpt-6.2-sol searched in all 15 and named 4 | Switched to gpt-6.2-sol (about $1.20 a week instead of $0.42) |
| Gemini with and without Google Search | With search: 14 of 15 answers with sources, 125 in total; without: none | Search switched on (about 4 cents a week) |

A test (`tests/test_models.py`) keeps the weekly checks on the chosen models.

## Scoring rationale

| Criterion | Weight | Why |
|---|---|---|
| Opens with a direct answer | 20 | Models prefer to lift a sentence that already answers the question |
| Contains a verifiable figure | 20 | Checkable numbers are what gets quoted |
| Case example | 15 | Ties the brand to the topic as a named entity, not just a claim |
| Named expert quote | 15 | A named human source reads as more citable than an anonymous claim |
| FAQ block | 10 | Mirrors how people phrase the question to the assistant |
| Matches the target question (≥60%) | 10 | Penalises well-written but off-topic content |
| 3–7 blocks | 10 | Enough substance to be useful, not so much it dilutes the answer |

## How it is built and checked

- **Tests:** about 600 Python and JavaScript unit tests, JSON schemas for all data
  files, and a Playwright test that clicks through every page in English and German on
  desktop and phone and fails on any script error. CI runs all of them, plus lint and a
  secret scan, on every pull request.
- **Agents:** most day-to-day work is done by Claude agents in GitHub Actions. One
  builds approved issues on a branch and opens a pull request, one reviews every pull
  request against the rules in `CLAUDE.md`, one writes the weekly answer page. `main`
  only takes pull requests with green checks, and the owner decides what is built and
  merged ([AGENTS.md](AGENTS.md)).
- **Cost discipline:** a monitoring run shows its cost estimate first and stops above a
  cap; the app adds up the estimated cost of every call per month; the cheapest model
  that measurably does the job is used.

## What's real and what's demo

The demo in the app uses *Contoso AI*, an invented company, so that anyone can click
through it without a key. Everything else is real: mention detection, the crawler and
its scoring, the GEO score, the fact check, and the weekly monitoring of this project's
own visibility.

## Learnings

- **Measure before you save money.** The cheaper models looked fine in single answers
  and only fell short when compared on the same questions: fewer searches, fewer
  competitors, statements the facts didn't back. The comparison cost less than a weekly run.
- **"No backend" is a feature to say out loud.** "Your key stays in your browser" is
  the pitch, not a footnote, and the CSP makes it checkable.
- **An honest rule of thumb beats a precise-looking number.** Stated weights and
  95% ranges on trends survive scrutiny better than a black-box score.
- **A brand-agnostic data model pays off.** The demo company was swapped out cleanly
  because nothing in the app refers to it by name, only through `data/*.json`.

## Proof mode: did our work change anything?

A rising curve proves little: the assistants change by themselves, and any week can be
lucky. Proof mode adds a comparison. The 15 key questions are split in two balanced
groups (balanced by topic and by how visible the brand was before). We work on one group
(pages, entries) and deliberately leave the other alone. Both groups are measured in
every weekly check.

- **Split.** Deterministic (seeded), questions sorted by topic and baseline visibility,
  each neighbouring pair split by a seeded coin. For this project the start is
  2026-12-14, the last check before anything was published.
- **Compare.** Per question: mention rate in the newest two weeks minus the rate before
  the start. Then the difference between the groups' average changes.
- **Why a permutation test over questions.** The unit that we chose to work on is the
  question, not the single answer. Answers to one question are not independent, so
  counting each as a data point would make small effects look certain. The test shuffles
  the work / comparison labels over the questions (exactly, or 2,000 seeded shuffles)
  and asks how often a gap this large appears by chance. It assumes nothing about the
  shape of the data.
- **Verdict.** *Effect likely*: work group rose, comparison group did not, chance
  below 10%. *Probably not our work*: both moved the same way by a similar amount.
  *Not clear yet*: anything else, under 2 weeks since the start, or fewer than 3
  questions in a group. For "not clear yet" no effect size is shown.

What it cannot prove: with 15 questions (about 7 per group) only large effects can show
up; it says nothing about why a page worked; work on one group can spill over to the other
(a page on one topic may lift a neighbouring question), which hides an effect rather than
inventing one; and the assistants' answers vary from run to run. Read the verdict as
"likely" or "not yet", never as proof.

## Status and limits

- API answers differ from what people see in the consumer apps.
- Answers vary from run to run; only rates over several runs mean something.
- The GEO score and the page score are rules of thumb, not validated measures.

What's done and what's next: [ROADMAP.md](../ROADMAP.md).
