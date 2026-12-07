"""REFERENT PROMPT (needless-ask fix #2; C:/w/INVESTIGATION-NEEDLESS-ASK-ROOT-1207.md track A, S1 order C:/w/S1-RESOLVER-API-1207.md).

  OFF (default)  every prompt text and the context the model reads are master's byte for byte: the prompt pins in
                 test_uct_agent_referent_prompt.py / test_uct_agent_ledger_pr2b.py hold, and referent_context returns its input.
  ON             UCT_AGENT_REFERENT_PROMPT=1: ONE precedence (words -> click -> the previous change's chart(s) -> clarify) replaces
                 the contradictory TARGETING / "this chart" / subject_chart rules in v1 and NL-1, is added to v2 (which had none),
                 and `conversation_memory.last_change_charts` carries the browser's valid previous-change set (its `subject_charts`).
Structure checks only: no phrase list, no model call (scripted callers).
"""
from __future__ import annotations

import hashlib
import importlib
import json
import types

import pytest

turn = importlib.import_module("api.services.uct_agent.turn")
v2 = importlib.import_module("api.services.uct_agent.turn_v2")

MASTER_PROMPT_SHA = "cb45130a344ba5954bc10dcfd83abb10053deb46f63c1e35a8524d8b31e64583"   # = test_uct_agent_referent_prompt.py
CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"},
                                        {"ref": "c2", "label": "Chart (AMD)", "symbol": "AMD"},
                                        {"ref": "c3", "label": "Chart (QQQ)", "symbol": "QQQ"}]}
CAPS = [{"name": "chart.setType", "domain": "chart", "target": "chart", "summary": "Change how price is drawn.",
         "hints": None, "risk": "local", "reversible": True,
         "args": {"type": "object", "properties": {"type": {"type": "string", "enum": ["candles", "bars", "line"]}},
                  "required": ["type"], "additionalProperties": False}}]
STEPS = ("1. the member's words name or place charts", "2. otherwise the chart marked `selected: true`",
         "3. otherwise `conversation_memory.last_change_charts`", "4. otherwise, with several charts, clarify")
OLD_RULES = ("with several charts and none selected, clarify", '"it" for a chart when none is `selected`',
             "that the member did not identify (by name, symbol, position", "conversation_memory (subject_chart, ")


def _sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def _on(monkeypatch):
    monkeypatch.setenv(turn.REFERENT_PROMPT_ENV, "1")


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv(turn.REFERENT_PROMPT_ENV, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


def _all_v1_texts():
    return {"legacy": turn.system_prompt([]), "parts": "".join(turn.system_parts(CAPS)),
            "nl1": "".join(turn.nl1_system_texts(CAPS)),
            "nl1_routed": "".join(turn.nl1_system_texts(CAPS, [{"id": "news", "title": "News"}], {"chart.setType"}))}


# ── OFF: master's bytes ──────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("val", [None, "", "0", "off", "false", "no", "garbage"])
def test_off_by_default_and_for_any_non_on_value(monkeypatch, val):
    if val is not None:
        monkeypatch.setenv(turn.REFERENT_PROMPT_ENV, val)
    assert turn.referent_prompt() is False
    assert _sha(turn.system_prompt([])) == MASTER_PROMPT_SHA
    for name, text in _all_v1_texts().items():
        assert "WHICH CHART" not in text and "last_change_charts" not in text, name


def test_off_the_texts_are_the_module_constants_and_the_context_is_untouched():
    assert turn._head() is turn._SYSTEM_HEAD and turn._tail() is turn._SYSTEM_TAIL
    assert turn._nl1_rules() is turn.NL1_RULES and turn._nl1_rules(routed=True) is turn.NL1_ROUTED_RULES
    ctx = {**CTX, "conversation_memory": {"subject_chart": "c1", "subject_charts": ["c1", "c2"]}}
    assert turn.referent_context(ctx) is ctx


def test_off_v2_system_has_no_referent_rule():
    st = v2._start("make it weekly", CTX, [], CAPS, None, None, None, None, "tok")
    assert "WHICH CHART" not in st["system"][0]["text"]


# ── ON: ONE precedence, in S1's order, replacing the contradictory rules ─────────────────────────────────────────
@pytest.mark.parametrize("on", ["1", "true", "on", "YES"])
def test_on_values(monkeypatch, on):
    monkeypatch.setenv(turn.REFERENT_PROMPT_ENV, on)
    assert turn.referent_prompt() is True


def test_on_every_v1_prompt_states_the_precedence_once_in_order_and_drops_the_old_rules(monkeypatch):
    _on(monkeypatch)
    for name, text in _all_v1_texts().items():
        assert text.count(turn.REFERENT_PRECEDENCE) == 1, name
        idx = [text.index(s) for s in STEPS]
        assert idx == sorted(idx), name                                   # words -> click -> previous change -> clarify
        for old in OLD_RULES:
            assert old not in text, (name, old)
        assert "never guess which one to change" in text, name           # the no-guess property stays
        assert "`last_change_charts` are the chart refs your previous change acted on" in text, name
        assert "it never picks a target on its own" in text, name        # subject_chart alone is not a referent


def test_on_nl1_references_and_glossary_follow_the_order(monkeypatch):
    _on(monkeypatch)
    for text in (turn.nl1_system_texts(CAPS)[0], "".join(turn.nl1_system_texts(CAPS, [{"id": "news", "title": "News"}], {"chart.setType"}))):
        assert turn._P4_NEW in text and turn._P4_OLD not in text
        if turn._glossary_text():
            assert turn._G_NEW in text and turn._G_OLD not in text


def test_on_changes_only_the_named_rules(monkeypatch):
    # Off -> on differs ONLY by the swapped texts: undo each swap and the master bytes come back.
    _on(monkeypatch)
    p = turn.system_prompt([])
    back = (p.replace(turn.REFERENT_PRECEDENCE, turn._P2_OLD).replace(turn._P1_NEW, turn._P1_OLD).replace(turn._P3_NEW, turn._P3_OLD))
    assert _sha(back) == MASTER_PROMPT_SHA


def test_on_the_master_prompt_pin_moves(monkeypatch):
    # Left failing on purpose under flag-on: AUDIT-1 measures and pins the new value (no value authored here).
    _on(monkeypatch)
    assert _sha(turn.system_prompt([])) != MASTER_PROMPT_SHA


def test_on_v2_gets_the_same_precedence_once(monkeypatch):
    _on(monkeypatch)
    for mode in ("search", "index"):
        monkeypatch.setenv(v2.TOOLS_ENV, mode)
        text = v2._start("make it weekly", CTX, [], CAPS, None, None, None, None, "tok")["system"][0]["text"]
        assert text.count(turn.REFERENT_PRECEDENCE) == 1, mode
        assert "last_change_charts" in text and "never picks a target on its own" in text


# ── ON: the memory field ─────────────────────────────────────────────────────────────────────────────────────────
def _mem(**m):
    return {**CTX, "conversation_memory": m}


def test_on_subject_charts_reaches_the_model_as_last_change_charts(monkeypatch):
    _on(monkeypatch)
    out = turn.referent_context(_mem(subject_chart="c2", subject_charts=["c2", "c1"], last_change=["chart.setType"]))
    assert out["conversation_memory"] == {"subject_chart": "c2", "last_change": ["chart.setType"], "last_change_charts": ["c2", "c1"]}
    assert out["charts"] is CTX["charts"]


def test_on_one_chart(monkeypatch):
    _on(monkeypatch)
    assert turn.referent_context(_mem(subject_charts=["c3"]))["conversation_memory"] == {"last_change_charts": ["c3"]}


@pytest.mark.parametrize("sent,want", [
    (["c1", "zz9", "c1", 7, None], ["c1"]),          # only refs the context publishes, deduped, in order
    (["zz9"], None), ([], None), ("c1", None), (None, None), ({"c1": 1}, None),
])
def test_on_never_adds_a_chart_the_context_does_not_have(monkeypatch, sent, want):
    _on(monkeypatch)
    mem = turn.referent_context(_mem(subject_charts=sent, subject_chart="c1"))["conversation_memory"]
    assert "subject_charts" not in mem
    assert mem.get("last_change_charts") == want
    assert mem["subject_chart"] == "c1"


def test_on_no_set_sent_means_no_field(monkeypatch):
    # The browser sends subject_charts only while the previous change is a valid referent; without it there is no step 3.
    _on(monkeypatch)
    ctx = _mem(subject_chart="c1", last_change=["chart.setType"])
    assert turn.referent_context(ctx) is ctx
    assert turn.referent_context(CTX) is CTX
    assert turn.referent_context({**CTX, "conversation_memory": None})["conversation_memory"] is None


def _resp(env):
    return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env))], stop_reason="end_turn",
                                 usage=types.SimpleNamespace(input_tokens=1, output_tokens=1))


def _user_text(on, monkeypatch):
    if on:
        _on(monkeypatch)
    calls = []
    env = {"disposition": "apply", "reply": "", "question": None, "ops": [{"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}],
           "unsupported_category": None, "research": None, "title": None, "correction": None, "wants_explanation": False}

    def caller(**kw):
        calls.append(kw)
        return _resp(env)
    turn.run_turn(message="now bars", context=_mem(subject_chart="c1", subject_charts=["c1", "c2"]), history=[],
                  capabilities=CAPS, caller=caller)
    return json.dumps(calls[0]["messages"][-1]["content"])


def test_run_turn_off_sends_the_memory_as_given(monkeypatch):
    t = _user_text(False, monkeypatch)
    assert "subject_charts" in t and "last_change_charts" not in t


def test_run_turn_on_sends_last_change_charts(monkeypatch):
    t = _user_text(True, monkeypatch)
    assert "last_change_charts" in t and "subject_charts" not in t


def test_v2_on_context_carries_last_change_charts(monkeypatch):
    _on(monkeypatch)
    st = v2._start("now bars", _mem(subject_charts=["c2"]), [], CAPS, None, None, None, None, "tok")
    t = json.dumps(st["messages"][-1]["content"])
    assert "last_change_charts" in t and "subject_charts" not in t
