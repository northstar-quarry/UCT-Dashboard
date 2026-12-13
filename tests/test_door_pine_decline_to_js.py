"""A PINE DECLINE IS NOT THE DOOR'S LAST WORD WHEN THE JAVASCRIPT LANE IS OPEN (2026-12-04, capability matrix Set A,
local subscription rig, items A0272 / A0600).

"label each change in <a UCT series> with its new value" names a label, so it goes to the script lane first
(`sc.wants_script`), which is the Pine lane. Pine on this engine cannot read UCT's series: it declined, and its own
reason said a JavaScript indicator could build it. The member was told no.

Held here (structural, never read off the decline's words; review of #3841):
  * a Pine decline (`sc.DECLINED_GATE`) of anything but a strategy hands the turn to the JavaScript lane, whose build
    stands (one extra call, only after a decline, only with room in the turn: `another_call_fits`);
  * CONTROLS: no JavaScript lane -> the Pine decline stands, one call; a strategy -> the Pine decline stands, no
    JavaScript call; the JavaScript lane declines too -> the Pine decline stands as it was; no room left in the turn ->
    the Pine decline stands, no JavaScript call.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import pytest

import json

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


AAPL = {"sym": "AAPL", "tf": "D"}
ACCEPTS_PINE = ["note.by", "offer", "script"]
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
#: (2026-12-04) a label request that names NO UCT series: one that does goes to the JavaScript lane first
#: (`test_door_uct_series_to_js`), so the Pine decline hand-off is held on a request the Pine lane still gets
ASK = "label every bar where the 10 EMA crosses the 30 EMA with the gap between them"
STRATEGY_ASK = "a strategy that buys the 20 day high and sells the 10 day low, label each entry"
PINE_REASON = ("A Pine script on this engine cannot read UCT's quarterly revenue series. A JavaScript indicator can read "
               "it and label each bar where it changes.")


def pine_declines(reply=PINE_REASON):
    answer = {"disposition": "unsupported", "reply": reply}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


def js_writes(source=RANGE_JS, reply="Labels each bar where the revenue figure changes with its new value."):
    answer = {"disposition": "script", "name": "Revenue changes", "source": source, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def js_declines(reply="That cannot be built as a JavaScript indicator."):
    answer = {"disposition": "unsupported", "reply": reply}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


def tools_called(client):
    return [c["tools"][0]["name"] for c in client.calls]


def test_THE_PRECONDITION_the_case_goes_to_the_script_lane_first():
    assert sc.wants_script(ASK) and not sc.names_a_method(ASK) and not dc.names_a_uct_series(ASK)
    assert dc.asks_for_strategy(STRATEGY_ASK) and not dc.asks_for_strategy(ASK)


def test_THE_CASE_a_pine_decline_hands_the_turn_to_the_javascript_lane(conv, clean_env, model, lane):
    client = model([pine_declines(), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    assert PINE_REASON not in json.dumps(r, ensure_ascii=False)


def test_CONTROL_no_javascript_lane_the_pine_decline_stands_in_one_call(conv, clean_env, model, lane):
    client = model([pine_declines()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_PINE)
    assert tools_called(client) == [sc.TOOL_NAME]
    assert r["ok"] is False and r["gate"] == sc.DECLINED_GATE and PINE_REASON in json.dumps(r, ensure_ascii=False)


def test_CONTROL_a_strategy_decline_stands_with_no_javascript_call(conv, clean_env, model, lane):
    client = model([pine_declines("That strategy cannot be backtested here.")])
    r = conv.converse(STRATEGY_ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert sjs.TOOL_NAME not in tools_called(client)
    assert r["ok"] is False and r["gate"] == sc.DECLINED_GATE      # (the strategy lane words its own decline)


def test_CONTROL_both_script_lanes_decline_the_pine_decline_stands(conv, clean_env, model, lane):
    client = model([pine_declines(), js_declines()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client)[:2] == [sc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["ok"] is False and r["gate"] == sc.DECLINED_GATE and PINE_REASON in json.dumps(r, ensure_ascii=False)


def test_CONTROL_no_room_in_the_turn_the_pine_decline_stands(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: False)
    client = model([pine_declines()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert sjs.TOOL_NAME not in tools_called(client)
    assert r["ok"] is False and r["gate"] == sc.DECLINED_GATE
