# Agents

Claude works on this repository through GitHub, on the owner's Claude
subscription (secret `CLAUDE_CODE_OAUTH_TOKEN`), never on the API key. The
owner decides what is built and what is merged.

| Agent | Workflow | Starts | Does |
| --- | --- | --- | --- |
| Build | `agent-build.yml` | Every two hours, 06:00-22:00 (Berlin), or by hand | Builds the next open issue labelled `agent` (`zuerst` first, then the oldest), runs every check, opens a pull request that closes the issue |
| Review | `agent-review.yml` | Every pull request from a `claude/` branch | One comment in German: what it does, rules, risks, a recommendation |
| Answer page | `agent-content.yml` | Mondays 10:00, after the weekly check | Writes one EN + DE answer page for a key question where no assistant names GEO Engine |
| Conflicts | `agent-conflicts.yml` | After every change on `main` | Merges `main` into a clashing pull request an agent opened (not the owner's own, which are kept up to date locally) and resolves it when both sides can be kept (the checks then run); otherwise explains in plain German what clashes and what it would do |
| Owner replies | `agent-go.yml` | Any comment by the owner on an agent pull request | Does what the comment says ("passt" agrees with the last proposal); "merge" merges once all checks are green |
| Proposals | `agent-ideas.yml` | Every morning at 06:00 | At most 3 open proposals (label `vorschlag`): plain German on top, an English spec below |
| Issue replies | `agent-issue-replies.yml` | Any comment by the owner on an issue | Always answers and ends with the owner's next step; on a proposal any short yes ("passt", "Super passt") approves and "nein" closes; on an approved issue it goes back into the queue; a new idea becomes a proposal |
| On request | `claude.yml` | `@claude …` in an issue or pull request, by the owner | Whatever the comment asks |

## Labels

- `agent`: approved; the build agent takes it.
- `vorschlag`: a proposal; nothing happens until the owner adds `agent`.
- `zuerst`: build this before the others.
- `in-arbeit`: an agent is building it.
- `hängt`: the agent stopped; read its comment, fix the issue text, remove the label.

`in-arbeit` and `hängt` are removed when an issue is closed (`labels-cleanup.yml`).

## Brakes

- Nothing is built without the `agent` label; only the owner can start `@claude`.
- `main` takes only pull requests with green checks (python, javascript, ui);
  agents cannot push to `main` or merge.
- No new work while three agent pull requests wait for review.
- Stop everything: Actions → the workflow → Disable workflow.

## The owner's day

Open the pull requests (GitHub app or the "Pull requests" tab). Each has a
review comment that ends with what to reply. Reply in plain words: "merge",
"passt", "lass die Tabelle weg", "was heißt das?". Nothing else is needed.

## A good issue

One outcome per issue; say what is wrong today, what should happen, and how
to tell it works (a test, an example). Point to files if you know them.
Agents follow CLAUDE.md; anything that costs API money needs the owner's yes.
The code is source-available under FSL-1.1-MIT: agents never call it open source
or MIT-licensed, add no license headers and leave `LICENSE` alone; the review
checks this.

Agents may not change `.github/workflows`; they put the change in the pull
request body, and the review checks it. Apply such a change only after that check.
