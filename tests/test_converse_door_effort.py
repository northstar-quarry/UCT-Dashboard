"""speed5 (2026-12-07): every Create Indicator door model call sends ONE effort (`CONVERSE_EFFORT`, default medium).

Mutants this file must kill (run via tools/remote_tests.py with the mutant applied):
  EF-1 `DOOR_EFFORT_DEFAULT = "high"`                        -> test_default_is_medium
  EF-2 drop `**dc.door_effort_kwargs()` from any one lane    -> test_<lane>_call_sends_effort
  EF-3 `CONVERSE_EFFORT=model` still sends output_config     -> test_model_sends_nothing
  EF-4 an unknown value passed through as the effort         -> test_unknown_value_is_the_default
"""
import types

import pytest

from api.services import definition_concierge as dc


class _Usage:
    input_tokens = 1
    output_tokens = 2


class _Client:
    timeout = None

    def __init__(self, seen):
        self.seen = seen
        self.messages = types.SimpleNamespace(create=self._create)

    def with_options(self, **_):
        return self

    def _create(self, **kwargs):
        self.seen.append(kwargs)
        return types.SimpleNamespace(content=[], usage=_Usage())


@pytest.fixture
def seen(monkeypatch):
    calls = []
    from api.services import engine
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: _Client(calls))
    monkeypatch.delenv(dc.DOOR_EFFORT_ENV, raising=False)
    return calls


def test_default_is_medium(monkeypatch):
    monkeypatch.delenv(dc.DOOR_EFFORT_ENV, raising=False)
    assert dc.door_effort_kwargs() == {"output_config": {"effort": "medium"}}


@pytest.mark.parametrize("level", ["low", "medium", "high", "xhigh", "max", " LOW "])
def test_each_level_is_sent(monkeypatch, level):
    monkeypatch.setenv(dc.DOOR_EFFORT_ENV, level)
    assert dc.door_effort_kwargs() == {"output_config": {"effort": level.strip().lower()}}


def test_model_sends_nothing(monkeypatch):
    monkeypatch.setenv(dc.DOOR_EFFORT_ENV, "model")
    assert dc.door_effort_kwargs() == {}


@pytest.mark.parametrize("junk", ["", "fast", "none", "0"])
def test_unknown_value_is_the_default(monkeypatch, junk):
    monkeypatch.setenv(dc.DOOR_EFFORT_ENV, junk)
    assert dc.door_effort_kwargs() == {"output_config": {"effort": "medium"}}


def _messages():
    return [{"role": "user", "content": "plot the 20 EMA"}]


def test_formula_call_sends_effort(seen, monkeypatch):
    from api.services import definition_conversation as dconv
    dconv._call_model(_messages())
    assert seen[-1]["output_config"] == {"effort": "medium"}
    monkeypatch.setenv(dc.DOOR_EFFORT_ENV, "low")
    dconv._call_model(_messages())
    assert seen[-1]["output_config"] == {"effort": "low"}


def test_pine_call_sends_effort(seen):
    from api.services import script_conversation
    script_conversation._call_model(_messages())
    assert seen[-1]["output_config"] == {"effort": "medium"}
    assert seen[-1]["tool_choice"]["type"] == "tool"


def test_js_call_sends_effort(seen):
    from api.services import script_js_conversation
    script_js_conversation._call_model(_messages())
    assert seen[-1]["output_config"] == {"effort": "medium"}


def test_model_value_reaches_every_lane_as_no_output_config(seen, monkeypatch):
    from api.services import definition_conversation as dconv, script_conversation, script_js_conversation
    monkeypatch.setenv(dc.DOOR_EFFORT_ENV, "model")
    for mod in (dconv, script_conversation, script_js_conversation):
        mod._call_model(_messages())
        assert "output_config" not in seen[-1]
