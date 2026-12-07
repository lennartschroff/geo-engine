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
