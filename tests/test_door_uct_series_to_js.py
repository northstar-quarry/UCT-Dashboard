"""A UCT SERIES BY NAME IS THE JAVASCRIPT LANE'S FIRST (2026-12-04, capability matrix pilot rerun A0766, local rig).

"label each change in AAII Bearish with its new value" names a label, so it went to the script lane, which is Pine.
A Pine script here cannot read a UCT series: on one run it declined (and the JavaScript lane built it, correctly, on
any chart); on the next it labelled the chart's own closes under the series' name, telling the member to open the
series as the chart. The route is now deterministic: a request that names a UCT series by its catalogue name goes to
the JavaScript lane first when it is open; its build stands, and when it does not build the Pine turn runs as before.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_pine_decline_to_js import js_declines, js_writes, pine_declines, tools_called


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


SPY = {"sym": "SPY", "tf": "D"}
ACCEPTS_PINE = ["note.by", "offer", "script"]
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
ASK = "label each change in AAII Bearish with its new value"
PLAIN = "label every new 20-bar high with its price"

NAMED = ["label each change in AAII Bearish with its new value",
         "label each change in Aluminum COT · Commercials with its new value",
         "label the trailing twelve months net margin five quarters before the latest one"]
NOT_NAMED = ["label every new 20-bar high with its price", "put a green triangle when close crosses the 20 SMA",
             "draw a box around the first 30 minutes", "mark new 52 week highs", "plot the close of a symbol I choose"]


def test_THE_DETECTOR_names_a_series_by_its_catalogue_name_and_nothing_else():
    assert all(dc.names_a_uct_series(m) for m in NAMED)
    assert not any(dc.names_a_uct_series(m) for m in NOT_NAMED)
    assert dc.names_a_uct_series(None) is False


def test_THE_PRECONDITION_the_case_would_go_to_the_script_lane():
    assert sc.wants_script(ASK) and sc.wants_script(PLAIN)


def test_THE_CASE_a_named_uct_series_goes_to_the_javascript_lane_first(conv, clean_env, model, lane):
    client = model([js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"


def test_CONTROL_no_javascript_lane_goes_to_the_pine_lane(conv, clean_env, model, lane):
    client = model([pine_declines()])
    conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_PINE)
    assert tools_called(client) == [sc.TOOL_NAME]


def test_CONTROL_a_label_that_names_no_series_goes_to_the_pine_lane_first(conv, clean_env, model, lane):
    client = model([pine_declines(), js_writes()])
    conv.converse(PLAIN, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client)[0] == sc.TOOL_NAME


def test_CONTROL_a_javascript_decline_falls_back_to_the_pine_turn(conv, clean_env, model, lane):
    client = model([js_declines(), pine_declines()])
    conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client)[:2] == [sjs.TOOL_NAME, sc.TOOL_NAME]
