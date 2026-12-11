"""Tests for scripts/new_client.py (client file with starter questions)."""
from __future__ import annotations

import json
import socket
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts import check_client as cc  # noqa: E402
from scripts import new_client as nc  # noqa: E402

ARGS = ["--name", "Contoso AI", "--website", "contoso.example", "--alias", "Contoso",
        "--competitor", "Fabrikam", "--topic", "AI agents", "--topic", "Model evaluation"]


def make(tmp_path, *extra, args=ARGS):
    out = tmp_path / "c.json"
    code = nc.main([*args, "--out", str(out), *extra])
    return code, out


def test_output_passes_hard_errors(tmp_path, capsys):
    code, out = make(tmp_path)
    data = json.loads(out.read_text(encoding="utf-8"))
    assert code == 0
    assert cc.hard_errors(data) == []
    assert 12 <= len(data["questions"]) <= 15
    assert data["run_list"] == [q["id"] for q in data["questions"]]
    assert "Expected cost per weekly run" in capsys.readouterr().out


def test_no_question_contains_the_brand(tmp_path):
    _, out = make(tmp_path)
    for q in json.loads(out.read_text(encoding="utf-8"))["questions"]:
        assert "contoso" not in q["text"].lower()


def test_brand_in_topic_is_dropped(tmp_path):
    args = ["--name", "Contoso AI", "--website", "contoso.example", "--topic", "Contoso AI", "--topic", "RAG"]
    _, out = make(tmp_path, args=args)
    texts = [q["text"] for q in json.loads(out.read_text(encoding="utf-8"))["questions"]]
    assert texts and all("contoso" not in t.lower() for t in texts)


def test_kinds_are_mixed(tmp_path):
    _, out = make(tmp_path)
    texts = " ".join(q["text"] for q in json.loads(out.read_text(encoding="utf-8"))["questions"])
    for word in ("cost", "alternatives", "budget", "choosing"):
        assert word in texts


def test_slug_rules():
    assert nc.client_slug("Contoso AI") == "contoso-ai"
    assert nc.client_slug("Müller & Söhne GmbH") == "muller-sohne-gmbh"
    assert nc.client_slug("  --A.B-- ") == "a-b"
    assert nc.client_slug("!!!") == ""


def test_default_path_uses_slug(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(nc, "ROOT", tmp_path)
    settings = Path(__file__).resolve().parent.parent / "data" / "monitoring_settings.json"
    assert nc.main([*ARGS, "--settings", str(settings)]) == 0
    assert (tmp_path / "clients" / "contoso-ai.json").is_file()


def test_refuses_to_overwrite_without_force(tmp_path, capsys):
    _, out = make(tmp_path)
    out.write_text("keep", encoding="utf-8")
    code, _ = make(tmp_path)
    assert code == 1 and out.read_text(encoding="utf-8") == "keep"
    assert "--force" in capsys.readouterr().err
    code, _ = make(tmp_path, "--force")
    assert code == 0 and out.read_text(encoding="utf-8") != "keep"


def test_bad_input(tmp_path, capsys):
    assert nc.main(["--name", "!!!", "--website", "contoso.example", "--out", str(tmp_path / "x.json")]) == 1
    assert nc.main(["--name", "A", "--website", "javascript:alert(1)", "--out", str(tmp_path / "x.json")]) == 1
    assert not (tmp_path / "x.json").exists()


def test_lang_de_gives_german_questions(tmp_path):
    _, out = make(tmp_path, "--lang", "de")
    qs = json.loads(out.read_text(encoding="utf-8"))["questions"]
    assert all(cc.detect_language(q["text"]) == "de" for q in qs)


def test_language_follows_the_tld():
    de = nc.build("Beispiel GmbH", "beispiel.de", [], [], ["Dächer"], None)
    en = nc.build("Contoso AI", "contoso.com", [], [], ["Roofs"], None)
    assert all(cc.detect_language(q["text"]) == "de" for q in de["questions"])
    assert all(cc.detect_language(q["text"]) == "en" for q in en["questions"])
    both = nc.build("Contoso AI", "contoso.com", [], [], ["Roofs"], "both")
    assert {cc.detect_language(q["text"]) for q in both["questions"]} == {"en", "de"}


def test_unknown_facts_stay_placeholders(tmp_path, capsys):
    args = ["--name", "Contoso AI", "--website", "contoso.example"]
    _, out = make(tmp_path, args=args)
    data = json.loads(out.read_text(encoding="utf-8"))
    assert data["categories"][0]["label_en"] == "[placeholder]"
    assert data["competitors"] == []
    assert "no --topic" in capsys.readouterr().out


def test_no_network(tmp_path, monkeypatch):
    def deny(*a, **k):
        raise AssertionError("network used")
    monkeypatch.setattr(socket, "socket", deny)
    monkeypatch.setattr(socket, "create_connection", deny)
    code, _ = make(tmp_path)
    assert code == 0
