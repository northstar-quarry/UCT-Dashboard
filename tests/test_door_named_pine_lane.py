"""A MEMBER WHO NAMES PINE GETS PINE WHEREVER THIS ENGINE CAN HOLD IT (2026-12-11, 600-idea dev set A, lane L "lane not
honoured": lane_specific-003/-005/-006/-008).

"Build it in Pine with a matrix that stores returns per weekday and month" and "use a map in Pine to count each candle
pattern" went to the Pine lane, which declined (this engine's Pine has no matrix or map), and the JavaScript lane answered
"this lane writes JavaScript rather than Pine". Held: a Pine decline of a request that NAMES Pine gets one repair inside
the turn's call limit (`script_conversation.NAMED_PINE_REPAIR`: a matrix or map is held in arrays), and its Pine build
stands; CONTROLS: a request that does not name Pine is handed to JavaScript as before, a second decline is handed on as
before, a strategy decline is not repaired, and no room left in the turn means no repair. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import SHORT, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_pine_decline_to_js import (ACCEPTS_JS, AAPL, ASK, js_writes, pine_declines,  # noqa: F401
                                                tools_called)
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


NAMED = "Build it in Pine with a matrix that stores returns per weekday and month, then show a 5x12 heatmap table"


def pine_writes(pine=SHORT, reply="Two averages; the 5x12 grid is kept as one array of 60 cells."):
    answer = {"disposition": "script", "reply": reply, "name": "Two averages", "pine": pine, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_s2", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


@pytest.mark.parametrize("words", [NAMED, "Use a map in Pine to count each pattern", "Pine: use arrays for pivots",
                                   "In Pine, use a user-defined type", "now give me the Pine version",
                                   "write a pine script for the RSI", "PINE SCRIPT please"])
def test_THE_DETECTOR_names_pine(words):
    assert dc.asks_for_pine(words), words


@pytest.mark.parametrize("words", ["plot PINE close", "add PINE to my chart", "write it in JS rather than Pine",
                                   "not in Pine please", "pineapple futures", "Pinecone", ASK, "", None])
def test_CONTROL_a_ticker_a_negation_or_no_mention_names_nothing(words):
    assert not dc.asks_for_pine(words), words


def test_THE_CASE_a_named_pine_decline_is_repaired_and_the_pine_build_stands(conv, clean_env, model, lane):
    client = model([pine_declines(), pine_writes()])
    r = conv.converse(NAMED, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME, sc.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert sc.NAMED_PINE_REPAIR in str(client.calls[1]["messages"])
    assert r["ok"] is True and r["turn"] == "script"


def test_CONTROL_an_unnamed_decline_goes_to_javascript_with_no_repair(conv, clean_env, model, lane):
    client = model([pine_declines(), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["turn"] == "js"


def test_THE_CASE_a_second_named_decline_stands_with_the_javascript_build_offered(conv, clean_env, model, lane):
    client = model([pine_declines(), pine_declines(), js_writes()])
    r = conv.converse(NAMED, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME, sc.TOOL_NAME]          # never swapped to JavaScript silently
    assert r["ok"] is False and r["gate"] == sc.DECLINED_GATE and dc.NAMED_LANE_OFFER in r["reason"]


def test_THE_CASE_a_named_pine_build_the_chart_withholds_stays_pine(conv, clean_env, model, lane, monkeypatch):
    from api.services import door_self_verify
    monkeypatch.setattr(door_self_verify, "chart_cannot_draw", lambda tags: True)
    client = model([pine_writes(), js_writes()])
    r = conv.converse("Pine: use arrays to keep the last 20 pivot highs", user_id="u1", view=empty_view(0), chart=AAPL,
                      admin=True, accepts=ACCEPTS_JS)
    assert sjs.TOOL_NAME not in tools_called(client)
    assert r["ok"] is True and r["turn"] == "script" and dc.NAMED_LANE_OFFER in r["reply"]


def test_CONTROL_an_unnamed_build_the_chart_withholds_still_goes_to_javascript(conv, clean_env, model, lane,
                                                                              monkeypatch):
    from api.services import door_self_verify
    monkeypatch.setattr(door_self_verify, "chart_cannot_draw", lambda tags: True)
    client = model([pine_writes(), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["turn"] == "js"


def test_CONTROL_no_room_no_repair(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: False)
    client = model([pine_declines()])
    r = conv.converse(NAMED, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME] and r["ok"] is False and r["gate"] == sc.DECLINED_GATE


def test_THE_REPAIR_writes_a_matrix_as_a_matrix_and_only_a_map_in_arrays():
    """(engine 133) the assistant's document lists matrices (`pine_authoring`'s MATRICES), so the repair no longer tells it
    to hold a matrix in one array; a map is still not in the document (engine 145 runs it for a member's own script, and
    it is not offered to the assistant yet), so it is still two arrays."""
    note = sc.NAMED_PINE_REPAIR
    assert "A matrix is written as a Pine matrix" in note and "MATRICES" in note
    assert "rows * columns" not in note and "r * columns + c" not in note        # the old matrix-in-an-array advice
    assert "a map is not in this document, so it is two arrays, keys and values" in note
    # CONTROL: the document the note points at does list matrices, and no map
    from api.services import pine_authoring
    doc = pine_authoring.document()
    assert "## MATRICES" in doc and "`matrix.new`" in doc and "`map.new" not in doc
