# Starting questions

The questions a brand starts with decide everything that is measured later.
This page lists the rules the app and `scripts/suggest_questions.py` follow, and
a before/after for two invented brands.

## Rules

The prompt (`questionsPrompt` in `app/monitor.js`, mirrored in `scripts/suggest_questions.py`) asks for:

1. **The website's words**, when known: page titles, headings and first lines, at most 2,000 characters (`siteDigest`).
   The app has page names from its website check; the Python script crawls up to 5 pages for free.
2. **Buying stages**, at least one question per stage and person: `discover` (a problem or wish),
   `compare` (options, alternatives to a known competitor), `decide` (price, trust, fit).
3. **The buyer's view** where buyer and user differ (parents for children, a manager for a team).
4. **Recommendation questions**: a question no answer names any company for shows nothing.
5. **Seasonal questions** from `data/occasions.json`: not built yet (the file does not exist); the prompt
   already takes `opts.occasions` and the output carries `season`.

The quality check (`questionIssues` / `checkQuestions` in `app/monitor.js`, mirror `scripts/question_quality.py`)
flags a question that:

| Reason | Rule |
| --- | --- |
| `brand` | names the company |
| `short` / `long` | has fewer than 5 or more than 25 words |
| `duplicate` | shares 80 % of its words with an earlier question |
| `copied` | copies 6 or more words in a row from the company description |
| `topic-case` | German only (nouns are capitalised): a topic label pasted in lower case into a sentence |

In the app, flagged questions stay unticked with the reason shown; the script leaves them out of `questions.json`.

**Shows nothing** (`silentQuestions` in `app/monitor.js`): a question with at least 3 answers where no answer
named the brand or a competitor and none cited a source. The function and its tests exist; the hint on the
Questions page is still to be built.

## Offline fallback

`scripts/generate_questions.py` (`starter_questions`) no longer puts the lower-case keyword into the middle
of a sentence: it uses the topic label as written. With `company_type: "consumer"` in `brand.json` it uses
phrases for private buyers (no "small business", "team", "agency").

## Company type, seasons and silent questions

- **Who buys** (setup, `company_type`): start-up, small, large, or "consumer" (private people). It picks the occasions in `data/occasions.json` that can fit (consumer: the ones marked `consumer`; everything else: `b2b`), and the prompt asks for 2 to 4 seasonal questions with their `season`. Seasonal questions are asked only inside their window (`monitoring/seasons.py`). `scripts/suggest_questions.py` does the same; an occasion id it does not know is dropped.
- **Consumer plan:** for "consumer" the assistant plan starts as `{claude: monthly}` (`default_plan` in `monitoring/assistant_plan.py`, `defaultPlan` in `app/monitor.js`), in the app and in `scripts/import_target.py` when `target.json` has no `assistants` key. A plan chosen on the Checks page wins, also "everyone weekly" (saved as an empty plan).
- **Shows nothing:** the Questions page lists key questions with at least 3 answers in which no assistant named the brand or a competitor and none cited a source. One click switches the question off (its answers stay) and adds the first plain question that passes the quality check and is not asked yet (`replacementQuestion`). No call is made.

## Before and after

The "before" lines come from the old template code. The "after" lines are **written by hand** to show what the
prompt asks for; they were not produced by a model (no paid call was made). Both brands are invented.

### Bunte Bahn (invented; wooden learning toys with movement for children aged 2 to 6)

| Before (old templates) | Problem |
| --- | --- |
| How do I get started with Learning toys with movement? | topic label pasted as a phrase; no provider question; no stage |
| Which provider of Learning toys with movement suits a small team with a tight budget? | B2B phrase ("small team") for a toy |
| How much does Learning toys with movement typically cost? | label pasted; no buyer (parents) |

| After | Stage | Rule it shows |
| --- | --- | --- |
| Which toys help a restless 3-year-old burn off energy indoors? | discover | buyer's view, recommends products |
| What are good alternatives to Spielwelt Muster for a toddler who likes to build and climb? | compare | alternative to a competitor |
| Is a wooden balance bike worth the price compared with a plastic one for a child of 3? | decide | price, fit |

### Contoso AI (fictional demo company; AI agents for support tickets)

| Before | After |
| --- | --- |
| Which provider of AI agents for customer support suits a small team with a tight budget? | What are good alternatives to Ticketly for an online shop with 5 support staff? (compare) |
| How do I get started with AI agents for customer support? | Which support tools can answer refund questions for my online shop on their own? (discover) |
| How much does AI agents for customer support typically cost? | How much does an AI support agent cost per resolved ticket? (decide) |

Note: the automatic check does not flag the "before" lines (none names the brand, none is short or long). They fail
on the prompt rules 2 to 4 (stage, buyer, recommendation), which a model has to follow, not a filter.

## Using the Python path

```
python scripts/suggest_questions.py --target targets/my-brand --dry-run     # prompt and cost, no call
python scripts/suggest_questions.py --target targets/my-brand --website https://example.com --offer "wooden toys"
```

The second form crawls up to 5 pages, shows the estimated cost and asks before one call (Gemini Flash-Lite if
`GEMINI_API_KEY` is set, else Claude Sonnet). `--yes` skips the question.
