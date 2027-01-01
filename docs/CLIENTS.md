# Clients

## Review mentions for a new client

The number "mentioned" is the core figure of a report. For a brand name made of
ordinary words, an assistant may use the words without meaning the brand. Before
the first report for a new client, check the hits once, after the first real
checks have run:

```
python3 scripts/review_mentions.py --client clients/acme.json
python3 scripts/review_mentions.py --target geo-engine      # a folder in targets/
python3 scripts/review_mentions.py --db monitoring/runs.sqlite
```

The script runs the same detection as the checks (`monitoring/mention_detection.py`)
over the stored answers. It makes no API calls, needs no network and always
exits with 0.

- **Hits:** one line per hit with date, assistant, question id, `named` (the
  name appears) or `cited` (the answer also links the brand's domain), and
  about 80 characters on each side. The match is marked `[[like this]]`.
  Read each line: is it the brand, or just the words?
- **Near-misses:** spellings the detection rejected (inside a longer word or a
  link, "ContosoAI" for "Contoso AI"), and single words of a multi-word name in
  answers without a hit. If one of them is the brand, add the spelling to the
  aliases in the client's setup.
- A false hit means the alias is too generic: use a longer alias or the
  domain as an alias.

## Cost per client and month

What did the checks of each client cost, to set next to its price? Download the
`monitoring-results-<client>` artifacts into one folder, one subfolder per
artifact, and run:

```
python3 scripts/client_costs.py results/
python3 scripts/client_costs.py results/ --csv > costs.csv
```

One row per client and month: answers and cost per assistant, the total and the
average per week with a check. It is an estimate, not a bill: it prices the
stored answers like the summary on the run page, with today's settings and
prices, also for older months. Failed calls are not stored and not counted.
No API calls, no network.
