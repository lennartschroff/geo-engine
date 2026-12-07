"""Guard against expensive models creeping into the weekly checks.

Monitoring asks many questions every week, so it must stay on the cheap
models below. The expensive writing model (Opus) belongs only to the app's
writing (WRITE_CFG) and to the price table that counts its cost. Change a
model here on purpose, with the cost estimate updated (CLAUDE.md: keep calls
cheap), never by accident in one of the copies.
"""
import json
import re
from pathlib import Path

from monitoring import run

ROOT = Path(__file__).resolve().parent.parent

# The models the checks may use, per engine. Adding one is a cost decision.
MONITORING_MODELS = {
    "claude": {"claude-sonnet-5", "claude-sonnet-5-5", "claude-haiku-5-5"},
    "gpt": {"gpt-5-mini", "gpt-6.2-sol"},
    "gemini": {"gemini-3.5-flash-lite"},
}
EXPENSIVE = re.compile(r"claude-(opus|fable|mythos)-[0-9-]+|gpt-5(?![-.]mini|[-.]nano)\b"
                       r"|gpt-[0-9.]+-astra|gemini-[0-9.]+-pro")


def _settings_models():
    s = json.loads((ROOT / "data" / "monitoring_settings.json").read_text(encoding="utf-8"))
    return {e: cfg["model"] for e, cfg in s["engines"].items()}


def _app_default_cfgs():
    text = (ROOT / "app" / "app.js").read_text(encoding="utf-8")
    pattern = (r"const DEFAULT_CFG = \{ claude: \{ model: '([^']+)'"
               r".*?gemini: \{ model: '([^']+)'.*?gpt: \{ model: '([^']+)'")
    found = re.findall(pattern, text)
    assert found, "DEFAULT_CFG not found in app/app.js; update this test"
    return [{"claude": c, "gemini": g, "gpt": o} for c, g, o in found]


def test_settings_use_only_monitoring_models():
    for engine, model in _settings_models().items():
        assert model in MONITORING_MODELS[engine], f"{engine}: {model} is not a monitoring model"


def test_run_py_defaults_use_only_monitoring_models():
    for engine, cfg in run.DEFAULT_ENGINE_CONFIG.items():
        assert cfg["model"] in MONITORING_MODELS[engine], f"run.py {engine}: {cfg['model']}"


def test_app_checks_use_the_same_models_as_the_settings():
    settings = _settings_models()
    for cfg in _app_default_cfgs():
        assert cfg == settings, "app/app.js DEFAULT_CFG and data/monitoring_settings.json disagree"


def test_expensive_models_only_where_the_app_writes():
    comment = ("//", "*", "#")
    allowed = ("WRITE_CFG", "USD_PER_MTOK")  # the writing model and its price
    files = [ROOT / "app" / "app.js", ROOT / "app" / "monitor.js", ROOT / "data" / "monitoring_settings.json",
             *sorted((ROOT / "monitoring").glob("*.py"))]
    for f in files:
        for nr, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            if EXPENSIVE.search(line) and not line.strip().startswith(comment) and not any(a in line for a in allowed):
                raise AssertionError(f"{f.relative_to(ROOT)}:{nr} uses an expensive model: {line.strip()[:120]}")


def test_the_expensive_pattern_tells_cheap_from_expensive():
    for m in ("claude-opus-5-5", "claude-fable-5-2", "gpt-5", "gpt-6.2-astra", "gemini-3.5-pro"):
        assert EXPENSIVE.search(m), m
    for m in ("claude-sonnet-5", "claude-haiku-5-5", "gpt-5-mini", "gpt-6.2-sol", "gemini-3.5-flash-lite"):
        assert not EXPENSIVE.search(m), m
