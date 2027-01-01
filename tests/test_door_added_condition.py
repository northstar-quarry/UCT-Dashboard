"""(2027-01-01, alerts-001 of a fresh run) A yes/no added to an indicator on the candles is a marker, or nothing at all: never a line
from 0 to 1 (`api/services/door_added_condition.py`). And a reply never says how much history is loaded."""
from __future__ import annotations

import pytest

from api.services import door_added_condition as dac
from api.services import reply_claims as rc

CLOSE, EMA = {"type": "series", "name": "close"}, {"type": "call", "name": "ema", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 20}]}
CROSS = {"type": "op", "name": "<", "args": [CLOSE, EMA]}
PRICE, PANE = ({"definition": {"placement": {"target": t}}} for t in ("price", "pane"))


def patch(tree=CROSS, label="Lost the 20 EMA", reply="Added the alert.", more=(), **out):
    return {"disposition": "change", "reply": reply, "ops": [{"op": "add_output", "key": "lost", "label": label, "tree": tree, **out},
                                                              {"op": "request_alert", "output": "lost"}, *more]}


def test_an_added_condition_on_the_candles_is_a_marker_and_says_so():
    got, n = dac.mended(patch(), PRICE)
    assert n == 1
    assert got["ops"][1] == {"op": "set_marker", "output": "lost", "shape": "triangleDown", "position": "aboveBar", "color": "#ef5350"}
    assert got["ops"][2]["op"] == "request_alert"
    assert got["assumptions"][0]["text"] == "Drawn as a small marker above each bar it is true on."
    up, _ = dac.mended(patch(label="Reclaimed the 20 EMA"), PRICE)
    assert (up["ops"][1]["shape"], up["ops"][1]["position"]) == ("triangleUp", "belowBar")


def test_one_the_reply_says_draws_nothing_is_hidden():
    got, n = dac.mended(patch(reply="Added a second alert; it draws nothing on the chart."), PRICE)
    assert n == 1 and got["ops"][0]["hidden"] is True and [o["op"] for o in got["ops"]] == ["add_output", "request_alert"]


@pytest.mark.parametrize("envelope,view", [
    (patch(), PANE),                                                                       # a 0/1 line in its own pane is a pane's to draw
    (patch(), {}),
    (patch(tree=EMA), PRICE),                                                              # a price line
    (patch(hidden=True), PRICE),
    (patch(more=[{"op": "set_marker", "output": "lost", "shape": "circle", "position": "inBar"}]), PRICE),   # its look is said
    (patch(more=[{"op": "set_background", "output": "lost"}]), PRICE),
    (patch(more=[{"op": "set_placement", "target": "pane"}]), PRICE),                      # the patch moves it to a pane
    (patch(more=[{"op": "add_output", "key": "b", "label": "b", "tree": {"type": "ref", "name": "lost"}}, ]), PRICE),
    ({"ops": None}, PRICE), (None, PRICE),
])
def test_CONTROL_anything_whose_look_is_settled_is_left_as_it_came(envelope, view):
    got, n = dac.mended(envelope, view)
    assert n == 0 and got is envelope


def test_a_reply_never_says_how_much_history_is_loaded():
    said = "The table counts gaps by size. Only about a year of daily bars is loaded here, so the count covers just those bars."
    assert rc.cut_loaded_length(said) == "The table counts gaps by size."
    for kept in ("It counts only the last year of bars.", "Only one day of the week is shaded.", "Hourly history reaches back only months."):
        assert rc.cut_loaded_length(kept) == kept
