"""A PART ONLY A SCRIPT DRAWS IS DECLARED, NOT DROPPED (2026-12-11, 600-idea dev set A, lane L: house_gallery-007).

"Draw an anchored VWAP from the most recent earnings bar ... and say so in the label" was built by the formula lane
without the label ("Not included: ... a formula here draws no free text labels, so that part needs a script"). The
hand-off to a script lane reads only the limit sentences the capability registry knows by their words, and this one it
did not. Held: the formula lane declares such a part in `note` (`NEEDS_SCRIPT_NOTE`, structure, not the reply's words),
and the door has the whole request written by the JavaScript lane, on an empty bench and on a bench alike; CONTROLS: no
note, one call; the JavaScript lane does not build, the formula build stands; a note on a decline is not this. No paid
calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_bench_edit_only_a_script_holds import js_writes as js_rewrites
from tests.test_door_pine_decline_to_js import ACCEPTS_JS, AAPL, js_writes, tools_called
from tests.test_p2_truth_server import RSI14, _B, conv, emits, empty_view, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


ASK = ("Draw an anchored VWAP that starts on the bar of the most recent earnings report; if earnings dates are not "
       "available, anchor it at the largest-volume bar in the last 63 bars and say so in the label")
def bench():
    o = out("rsi", RSI14, label="RSI", type_="value")
    o["formula"] = "rsi(close, 14)"
    return view(1, [o], name="RSI")


def js_declines():
    answer = {"disposition": "unsupported", "reply": "That cannot be built as a JavaScript indicator."}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


NOTE = dc.NEEDS_SCRIPT_NOTE + " a label naming which anchor was used"
#: the stand-in build holds the number ASK names (63 bars): a build without it is owed the named-condition repair first
#: (`door_self_verify.missing_conditions`, #4890), which is another rule's call
BUILT = {"type": "call", "name": "sma", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 63}]}
BUILT_JS = RANGE_JS.replace("default: 14", "default: 63")
assert BUILT_JS != RANGE_JS


def built(note=NOTE, revision=0):
    extra = {"note": note} if note else {}
    return emits(env(revision, [{"op": "add_output", "key": "v", "tree": BUILT, "label": "AVWAP"}],
                     reply="Anchored VWAP from the earnings bar.", **extra))


def test_THE_RULE_is_in_the_prompt_and_reads_structure():
    assert dc.NEEDS_SCRIPT_RULE in dc.system_prompt()
    assert dc.declares_script_part({"disposition": "change", "envelope": {"note": NOTE}})
    assert dc.declares_script_part({"disposition": "change", "envelope": {"note": NOTE.upper()}})
    assert not dc.declares_script_part({"disposition": "change", "envelope": {"note": dc.NEEDS_SCRIPT_NOTE}})
    assert not dc.declares_script_part({"disposition": "unsupported", "envelope": {"note": NOTE}})
    assert not dc.declares_script_part({"disposition": "change", "envelope": {"note": "a private remark"}})
    assert not dc.declares_script_part(None)


def test_THE_CASE_an_empty_bench_build_with_a_declared_part_is_written_whole_by_javascript(conv, clean_env, model,
                                                                                           lane, monkeypatch):
    # (2026-12-13) the program written here is a stand-in, not the ask's build: the parts checklist (`ask_parts`) is off
    monkeypatch.setenv("DOOR_PARTS_CHECKLIST", "off")
    client = model([built(), js_writes(BUILT_JS)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"


def test_THE_CASE_on_a_bench_the_bench_is_written_again_with_the_part(conv, clean_env, model, lane):
    client = model([built(revision=1), js_rewrites()])
    r = conv.converse("label which anchor was used", user_id="u1", view=bench(), chart=AAPL, admin=True,
                      accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["turn"] == "js" and r["script"].get("replaces_bench") is True


def test_CONTROL_no_note_one_call(conv, clean_env, model, lane):
    client = model([built(note=None)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME] and r["envelope"]["disposition"] == "change"


def test_CONTROL_javascript_does_not_build_the_formula_build_stands(conv, clean_env, model, lane):
    client = model([built(), js_declines(), js_declines()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client)[:2] == [dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["ok"] is True and r.get("envelope", {}).get("disposition") == "change" and r.get("turn") != "js"
