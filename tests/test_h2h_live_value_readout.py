"""(2026-12-08 head-to-head, H08) A QUESTION ABOUT A VALUE NOW IS ANSWERED WITH A BUILT READOUT, NEVER A FLAT DECLINE.

"what's the RSI 14 right now and how far is price from the 200 day, in percent?" was answered "I only write
indicators" with the terms explained. The formula turn is now told (`LIVE_VALUE_RULE`) to build a small chart table on
the newest bar holding each asked value, each formula said; an answer in words only is sent back once
(`LIVE_VALUE_GATE`), and the last attempt ships as it is. No paid calls.
"""
from __future__ import annotations

import inspect

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import _B
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- fixture by name
from api.services import script_js_conversation as sjs


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


H08 = "what's the RSI 14 right now and how far is price from the 200 day, in percent?"
CHART = {"sym": "AAPL", "tf": "D"}


@pytest.mark.parametrize("ask", [
    H08,
    "where is AAPL vs its 50 day today?",
    "how far above the 200 day is it currently",
    "what is the current atr",
    "current reading of the RSI",
])
def test_a_question_about_a_value_now_is_a_live_value_ask(ask):
    assert dc.live_value_ask(ask) is True


@pytest.mark.parametrize("ask", [
    "what does the rsi mean",                       # explains a thing
    "what is the rsi",                              # no now word
    "plot the RSI now",                             # a build ask
    "show me when it's extended",                   # a build ask
    "mark when the RSI is above 70 today",          # a build ask
    "what's the RSI right now, and plot it",        # a question that also asks for a build
    "what does the current RSI reading mean",       # explains a thing, with a now word
    "",
])
def test_control_an_explanation_or_a_build_ask_is_not(ask):
    assert dc.live_value_ask(ask) is False


def _sent(client, i=0):
    content = client.calls[i]["messages"][-1]["content"]
    return content if isinstance(content, str) else str(content)


def test_the_turn_is_told_to_build_the_readout(conv, clean_env, model):
    words = env(0, disposition="answer", reply="I only write indicators.")
    client = model([dc_emit(words), dc_emit(words), dc_emit(words), dc_emit(words)])
    conv.converse(H08, user_id="u1", view=empty_view(0), chart=CHART, admin=True)
    assert "live_value" in _sent(client, 0) and "set_table" in _sent(client, 0)


def test_a_words_only_answer_is_sent_back_once_as_a_readout(conv, clean_env, model):
    words = env(0, disposition="answer", reply="I only write indicators.")
    client = model([dc_emit(words), dc_emit(words), dc_emit(words), dc_emit(words)])
    conv.converse(H08, user_id="u1", view=empty_view(0), chart=CHART, admin=True)
    assert len(client.calls) >= 2
    assert dc.LIVE_VALUE_GATE.split(":", 1)[1] in _sent(client, 1) or "value is NOW" in _sent(client, 1)


def test_a_decline_as_unsupported_is_sent_back_once_as_a_readout(conv, clean_env, model):
    words = env(0, disposition="unsupported", reply="I can't read the live number off your chart.")
    client = model([dc_emit(words), dc_emit(words), dc_emit(words), dc_emit(words)])
    conv.converse("what's the current RSI 2 reading?", user_id="u1", view=empty_view(0), chart=CHART, admin=True)
    assert len(client.calls) >= 2
    assert "value is NOW" in _sent(client, 1)


def test_control_an_explanation_is_answered_in_one_call(conv, clean_env, model):
    words = env(0, disposition="answer", reply="RSI measures momentum.")
    client = model([dc_emit(words), dc_emit(words)])
    conv.converse("what does the rsi mean", user_id="u1", view=empty_view(0), chart=CHART, admin=True)
    assert len(client.calls) == 1
    assert "live_value" not in _sent(client, 0)


def test_the_gate_is_a_guard_with_a_member_sentence_and_never_fires_on_a_picture():
    assert dc.LIVE_VALUE_GATE in dc.GUARD_REFUSALS
    src = inspect.getsource(dc._converse_turn)
    gate = src[src.index("raise _Refused(LIVE_VALUE_GATE") - 300:src.index("raise _Refused(LIVE_VALUE_GATE")]
    assert "not soft_final" in gate and "not picture" in gate and "live_value_ask(message)" in gate
    assert "set_table" in dc.LIVE_VALUE_RULE and "formula" in dc.LIVE_VALUE_RULE


def test_a_built_readout_is_never_replaced_by_the_script_lanes_words(conv, clean_env, model, lane):
    """X08b on the local door: the formula lane BUILT the readout, a lane-limit sentence in its reply handed the turn to
    the JavaScript lane, and that lane's words ("I can't read a live number") replaced the build."""
    from tests.test_script_conversation import A_PATCH
    built = {**A_PATCH, "reply": "Built a readout table on the newest bar. This chart can't draw a true vertical line."}
    words = _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME,
                           input={"disposition": "answer", "reply": "I can't read a live number; I write indicators."})],
               stop_reason="tool_use", usage=_B(input_tokens=900, output_tokens=40))
    client = model([dc_emit(built), words, words])
    r = conv.converse("what's the current RSI 2 reading?", user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                      accepts=["note.by", "offer", "script", "js"])
    tools = [c["tools"][0]["name"] for c in client.calls]
    assert tools[0] == dc.TOOL_NAME, tools
    assert sjs.TOOL_NAME in tools, tools            # the hand-off ran (the lane-limit sentence) ...
    assert r.get("disposition") == "change" and r.get("turn") == "patch", (r.get("turn"), r.get("reply"))   # ... and lost


def dc_emit(envelope):
    return emits(envelope)
