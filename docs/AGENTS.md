# Agents

Claude works on this repository through GitHub, on the owner's Claude
subscription (secret `CLAUDE_CODE_OAUTH_TOKEN`), never on the API key. The
owner decides what is built and what is merged.

| Agent | Workflow | Starts | Does |
| --- | --- | --- | --- |
| Build | `agent-build.yml` | 07:00, 13:00, 19:00 (Berlin), or by hand | Builds the oldest open issue labelled `agent`, runs every check, opens a pull request that closes the issue |
| Review | `agent-review.yml` | Every pull request from a `claude/` branch | One comment in German: what it does, rules, risks, a recommendation |
| Answer page | `agent-content.yml` | Mondays 10:00, after the weekly check | Writes one EN + DE answer page for a key question where no assistant names GEO Engine |
| On request | `claude.yml` | `@claude …` in an issue or pull request, by the owner | Whatever the comment asks |

## Labels

- `agent`: approved; the build agent takes it.
- `vorschlag`: a proposal; nothing happens until the owner adds `agent`.
- `in-arbeit`: an agent is building it.
- `hängt`: the agent stopped; read its comment, fix the issue text, remove the label.

## Brakes

- Nothing is built without the `agent` label; only the owner can start `@claude`.
- `main` takes only pull requests with green checks (python, javascript, ui);
  agents cannot push to `main` or merge.
- No new work while three agent pull requests wait for review.
- Stop everything: Actions → the workflow → Disable workflow.

## A good issue

One outcome per issue; say what is wrong today, what should happen, and how
to tell it works (a test, an example). Point to files if you know them.
Agents follow CLAUDE.md; anything that costs API money needs the owner's yes.
