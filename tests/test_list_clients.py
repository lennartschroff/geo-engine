"""Tests for scripts/list_clients.py (one monitoring job per client file)."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts import list_clients as lc  # noqa: E402


def test_no_clients_folder_gives_the_default_run(tmp_path):
    assert lc.clients(tmp_path) == [lc.DEFAULT]


def test_empty_clients_folder_gives_the_default_run(tmp_path):
    (tmp_path / "clients").mkdir()
    assert lc.clients(tmp_path) == [lc.DEFAULT]


def test_one_entry_per_client_file_with_its_own_artifact(tmp_path):
    folder = tmp_path / "clients"
    folder.mkdir()
    for name in ("beta-gmbh", "acme"):
        (folder / f"{name}.json").write_text("{}")
    (folder / "notes.txt").write_text("ignored")
    assert lc.clients(tmp_path, private=True) == [
        {"name": "acme", "file": "clients/acme.json", "artifact": "monitoring-results-acme"},
        {"name": "beta-gmbh", "file": "clients/beta-gmbh.json", "artifact": "monitoring-results-beta-gmbh"},
    ]


def test_unsafe_file_names_are_refused(tmp_path):
    folder = tmp_path / "clients"
    folder.mkdir()
    (folder / "Müller & Söhne.json").write_text("{}")
    with pytest.raises(ValueError, match="lower-case"):
        lc.clients(tmp_path, private=True)


def test_client_files_are_refused_in_a_public_repository(tmp_path):
    folder = tmp_path / "clients"
    folder.mkdir()
    (folder / "acme.json").write_text("{}")
    with pytest.raises(ValueError, match="not private"):
        lc.clients(tmp_path, private=False)


def test_main_prints_a_github_output_line(capsys, monkeypatch):
    monkeypatch.setattr(lc, "clients", lambda private: [lc.DEFAULT])
    assert lc.main([]) == 0
    line = capsys.readouterr().out.strip()
    assert line.startswith("clients=")
    assert json.loads(line.removeprefix("clients=")) == [lc.DEFAULT]
