import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import report_run_failure as r  # noqa: E402

URL = "https://github.com/o/r/actions/runs/1"


@pytest.mark.parametrize("error,cause", [
    ("Your credit balance is too low to access the Anthropic API", "empty credit"),
    ("Error code: 401 - invalid x-api-key", "invalid key"),
    ("429 Too Many Requests", "rate limit"),
    ("No engines left to run: none of the enabled engines has an API key", "no key"),
    ("Every engine failed, nothing was saved: ['claude']", "all engines failed"),
    ("Aborting: estimated $9.00 exceeds the budget", "budget"),
    ("something odd happened", "unknown"),
    ("429 RESOURCE_EXHAUSTED: You exceeded your current quota, please check your plan and billing details",
     "rate limit"),
    ("Error code: 429 - insufficient_quota: You exceeded your current quota", "empty credit"),
    ("Aborting: estimated $4012.0000 exceeds the budget", "budget"),
    ("Error code: 4290", "unknown"),
])
def test_cause_text(error, cause):
    assert r.classify(error)[0] == cause
    title, body = r.build_issue("acme", error, URL, "2026-12-07")
    assert title == "Wochenlauf fehlgeschlagen 2026-12-07"
    assert "acme" in body and URL in body and error in body
    assert r.classify(error)[1] in body


def test_missing_error_and_log(tmp_path):
    _, body = r.build_issue("", "", URL, "2026-12-07")
    assert "keine Meldung" in body and "default" in body
    log = tmp_path / "run.log"
    log.write_text("x\n::error title=Monitoring run failed::first\n::error title=Monitoring run failed::429 limit\n")
    assert r.error_from_log(str(log)) == "429 limit"
    assert r.error_from_log(str(tmp_path / "none.log")) == ""


def test_no_secret_values_printed(capsys):
    err = "bad key sk-ant-api03-ABCDEFGH12345678 and AIzaSyA1234567890123456789012 api_key=hunter2 Bearer abc.def"
    assert r.main(["--error", err, "--dry-run"]) == 0
    out = capsys.readouterr().out
    for secret in ("sk-ant-api03", "AIzaSy", "hunter2", "abc.def"):
        assert secret not in out
    assert "[redacted]" in out


def test_long_error_is_cut():
    assert len(r.redact("x " * 2000)) <= r.MAX_ERROR + 2


def _fake_gh(open_issues):
    calls = []

    def gh(args):
        calls.append(args)
        return json.dumps(open_issues) if args[:2] == ["issue", "list"] else ""
    return gh, calls


def test_new_issue_when_none_open(monkeypatch):
    monkeypatch.setenv("GITHUB_REPOSITORY_OWNER", "acme-owner")
    gh, calls = _fake_gh([])
    assert r.report("T", "B", gh) == "new issue"
    create = calls[-1]
    assert create[:2] == ["issue", "create"]
    assert r.LABEL in create and "--assignee" in create and "acme-owner" in create
    assert ["label", "create", r.LABEL] == calls[-2][:3]


def test_comment_when_issue_open():
    gh, calls = _fake_gh([{"number": 7}])
    assert r.report("T", "B", gh) == "comment on #7"
    assert calls[-1][:3] == ["issue", "comment", "7"]
    assert not any(c[:2] == ["issue", "create"] for c in calls)


def test_dry_run_calls_no_github(monkeypatch, capsys):
    monkeypatch.setattr(r, "_gh", lambda a: pytest.fail("gh called"))
    assert r.main(["--error", "429", "--client", "acme", "--dry-run"]) == 0
    assert "Wochenlauf fehlgeschlagen" in capsys.readouterr().out
