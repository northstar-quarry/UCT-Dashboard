"""Grader diagnostics fc76b4b (2026-12-06): classes U, V and W.

U: a typed "undo" about the formula on the bench went to the writer, which rewrote from memory and cleared the preview.
   The window restores the previous build itself (`authoringSession.typedUndoTurn`); the door answers with no call.
V: a follow-up naming the outputs of a companion split off beside the bench went to the formula on the bench.
W: a value read of a named built-in ("current reading of the UCT RS Rating") was refused by the built-in-name gate.
Each rail carries its own mutant: the detector off must turn it red.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, CARRIED_JS, CHART, RANGE_JS_20, writes_js
from tests.test_door_sweep_final2_classes_dec3 import provider  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

CLOSE = {"type": "series", "name": "close"}


def bench(revision=1):
    return view(revision, [out("rsi_line", CLOSE, label="RSI", type_="series")], name="RSI overbought")


def ask(conv, words, **kw):
    return conv.converse(words, user_id="u1", view=bench(), chart=CHART, admin=True, accepts=ACCEPTS_JS, **kw)


# ── W ────────────────────────────────────────────────────────────────────────────────────────────────────────────
VALUE_READS = ["current reading of the UCT RS Rating", "UCT RS Rating right now",
               "show me the current value of the UCT RS Rating", "UCT RS Rating value now",
               "give me the latest UCT RS Rating reading"]
BUILDS = ["Add the UCT RS Rating", "Plot the UCT RS Rating now", "add a line at the current value of the UCT RS Rating"]


@pytest.mark.parametrize("words", VALUE_READS)
def test_W_a_value_read_of_a_built_in_passes_the_built_in_name_gate(words):
    got = dc.understand_turn(words, CHART)
    assert not got.get("refusal"), got.get("refusal")
    assert got["advisory"] is True


@pytest.mark.parametrize("words", BUILDS)
def test_W_CONTROL_an_authoring_ask_is_no_value_read(words):
    assert not dc.value_read_ask(words)


def test_W_CONTROL_the_bare_built_in_still_meets_its_gate():
    assert (dc.understand_turn("Add the UCT RS Rating", CHART).get("refusal") or {}).get("gate") == dc.NAMED_BUILT_IN_GATE


@pytest.mark.parametrize("words", VALUE_READS)
def test_W_MUTANT_without_the_reader_the_gate_refuses(words, monkeypatch):
    monkeypatch.setattr(dc, "value_read_ask", lambda message: False)
    assert (dc.understand_turn(words, CHART).get("refusal") or {}).get("gate") == dc.NAMED_BUILT_IN_GATE


# ── U ────────────────────────────────────────────────────────────────────────────────────────────────────────────
ANSWER = emits(env(1, [], disposition="answer", reply="Rewrote it."))


@pytest.mark.parametrize("words", ["undo", "undo that", "go back to the previous version", "revert it"])
def test_U_undo_about_the_bench_is_answered_with_no_call(conv, clean_env, provider, lane, words):
    client = provider([ANSWER])
    r = ask(conv, words)
    assert client.calls == [], [c["tools"][0]["name"] for c in client.calls]
    assert r["ok"] is True and r["reply"] == dc.BENCH_UNDO_REPLY and r["envelope"]["ops"] == []


def test_U_MUTANT_without_the_backstop_the_writer_is_asked(conv, clean_env, provider, lane, monkeypatch):
    monkeypatch.setattr(conv, "undo_ask", lambda message: False)
    client = provider([ANSWER])
    ask(conv, "undo")
    assert len(client.calls) == 1


# ── V ────────────────────────────────────────────────────────────────────────────────────────────────────────────
COMPANION = {**CARRIED_JS, "companion": True}


def test_V_a_follow_up_naming_the_companion_reaches_it(conv, clean_env, provider, lane):
    client = provider([writes_js(RANGE_JS_20)])
    r = ask(conv, "make the range length 20", script=COMPANION)
    assert [c["tools"][0]["name"] for c in client.calls] == [sjs.TOOL_NAME]
    assert r["ok"] is True and r["script"]["source"] == RANGE_JS_20 and r["script"]["companion"] is True


def test_V_CONTROL_a_follow_up_naming_the_bench_stays_on_the_bench(conv, clean_env, provider, lane):
    assert not dc.companion_named("make the rsi line orange", dc.carried_script(COMPANION)[0], bench())
    assert dc.companion_named("make the range length 20", dc.carried_script(COMPANION)[0], bench())


def test_V_MUTANT_without_the_companion_mark_the_bench_takes_it(conv, clean_env, provider, lane):
    client = provider([ANSWER])
    ask(conv, "make the range length 20", script=dict(CARRIED_JS))
    assert [c["tools"][0]["name"] for c in client.calls][:1] == [dc.TOOL_NAME]


def test_V_a_second_indicator_is_marked_a_companion():
    got = dc.as_companion({"ok": True, "turn": "js", "script": {"source": "x", "name": "y"}})
    assert got["script"]["companion"] is True
    assert dc.as_companion({"ok": False, "gate": "g"}) == {"ok": False, "gate": "g"}
