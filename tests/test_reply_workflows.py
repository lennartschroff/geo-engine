"""The shell steps that read the owner's comments (agent-issue-replies.yml,
agent-go.yml), run for real with a fake `gh`. A comment is free text: an
apostrophe or a quote in it must never stop the workflow."""

import os
import subprocess
from pathlib import Path

import pytest
import yaml

WORKFLOWS = Path(__file__).resolve().parent.parent / ".github" / "workflows"

FAKE_GH = """#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
if [ "$1 $2" = "pr view" ]; then echo "claude/some-branch owner/repo"; fi
"""


def run_step(tmp_path, workflow, step_id, body, **env):
    """Runs one step like the runner does (bash -e); returns (exit code, outputs, gh calls)."""
    jobs = yaml.safe_load((WORKFLOWS / workflow).read_text(encoding="utf-8"))["jobs"]
    script = next(s["run"] for j in jobs.values() for s in j["steps"] if s.get("id") == step_id)
    for name, text in {"gh": FAKE_GH, "sleep": "#!/bin/sh\n"}.items():
        (tmp_path / name).write_text(text)
        (tmp_path / name).chmod(0o755)
    out, log = tmp_path / "output", tmp_path / "gh.log"
    out.touch()
    log.touch()
    full = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}", "GITHUB_OUTPUT": str(out), "GH_LOG": str(log),
            "REPO": "owner/repo", "BODY": body, **env}
    p = subprocess.run(["bash", "-e", "-c", script], env=full, capture_output=True, text=True)
    return p.returncode, out.read_text(), log.read_text()


def reply(tmp_path, body, labels="vorschlag"):
    return run_step(tmp_path, "agent-issue-replies.yml", "word", body, N="7", LABELS=labels)


def comment(tmp_path, body):
    return run_step(tmp_path, "agent-go.yml", "pr", body, PR="7")


FREE_TEXT = ["Waiting for the owner's yes on the spend.", 'Der Titel "Neu fehlt noch etwas Text', "a \\ b\nzwei Zeilen"]


@pytest.mark.parametrize("body", FREE_TEXT)
def test_free_text_goes_to_the_agent(tmp_path, body):
    code, out, calls = reply(tmp_path, body)
    assert code == 0 and "done=false" in out and calls == ""


@pytest.mark.parametrize("body", ["passt", "Super passt!", " ja,\npasst \n", '"passt"', "'passt'"])
def test_a_short_yes_approves(tmp_path, body):
    code, out, calls = reply(tmp_path, body)
    assert code == 0 and "done=true" in out and "--add-label agent" in calls


@pytest.mark.parametrize("body", ["nein", "Nein.\n", '"nein"'])
def test_no_closes_the_proposal(tmp_path, body):
    code, out, calls = reply(tmp_path, body)
    assert code == 0 and "done=true" in out and "issue close 7" in calls


def test_a_doubt_is_no_yes(tmp_path):
    for body in ("passt nicht", "passt das?"):
        assert "done=false" in reply(tmp_path, body)[1]


@pytest.mark.parametrize("body", FREE_TEXT)
def test_free_text_on_a_pull_request_starts_the_agent(tmp_path, body):
    code, out, calls = comment(tmp_path, body)
    assert code == 0 and "branch=claude/some-branch" in out and "pr merge" not in calls


@pytest.mark.parametrize("body", ["merge", "Merge!", " bitte  mergen\n"])
def test_merge_word_merges(tmp_path, body):
    code, out, calls = comment(tmp_path, body)
    assert code == 0 and "branch=" not in out and "pr merge 7" in calls
