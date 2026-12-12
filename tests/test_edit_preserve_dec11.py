"""(2026-12-11, REPORT-1200 "follow-up edit broke something": 30 FAIL on set A, 31 on held-out B) An edit that only
ADDS keeps everything it did not name.

volatility_regime-001: "add an Extreme regime above 95" cleared the 33/67 guide lines; breadth-023: "add IWM" moved
the 3/5 levels; long_conversation-013: "mark crosses of %K over %D below 20" removed the 80/20 lines. A follow-up
whose words only add may not remove or hide what the view draws (`edit_preserve.unasked_removals`); the formula lane
sends such a patch back for its one repair (`check_unasked_removals`, a soft gate).
"""
from __future__ import annotations

import pytest

from api.services import edit_preserve as ep
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CLOSE = {"type": "series", "name": "close"}


def _view(levels=(33, 67), keys=("pct",)):
    v = view(2, [out(k, call("percentrank", CLOSE, num(100)), label=k) for k in keys])
    v["definition"]["levels"] = list(levels)
    return v


def test_THE_FINDING_an_add_that_clears_the_levels_takes_them_away():
    patch = env(2, [{"op": "set_levels", "values": [95]}])
    assert ep.unasked_removals(patch, "add an Extreme regime above 95", _view()) == ["the levels at 33, 67"]


def test_THE_FINDING_an_add_that_removes_a_line_takes_it_away():
    patch = env(2, [{"op": "remove_output", "output": "os"}])
    assert ep.unasked_removals(patch, "mark crosses of %K over %D below 20", _view(keys=("k", "os"))) == ["the line 'os'"]


@pytest.mark.parametrize("message", [
    "add 95 and remove the 33 line", "add a 95 level instead of the others", "also change the levels to 95",
    "add 95 and keep only that level", "add a 95 guide and move the others", "show just the 95 level",
])
def test_CONTROL_words_that_take_away_or_change_are_the_member_s(message):
    assert ep.ADDS.search(message)                     # each reads as an add too: the take-away words decide
    patch = env(2, [{"op": "set_levels", "values": [95]}])
    assert ep.unasked_removals(patch, message, _view()) == []


def test_CONTROL_an_add_that_keeps_the_levels_or_redraws_one_as_a_line_takes_nothing():
    keep = env(2, [{"op": "set_levels", "values": [33, 67, 95]}])
    assert ep.unasked_removals(keep, "add a 95 line", _view()) == []
    redraw = env(2, [{"op": "set_levels", "values": []},
                     {"op": "add_output", "key": "l33", "tree": num(33)}, {"op": "add_output", "key": "l67", "tree": num(67)}])
    assert ep.unasked_removals(redraw, "add 33 and 67 lines", _view()) == []


def test_CONTROL_a_hidden_helper_removed_is_not_a_drawn_thing():
    v = _view(keys=("pct", "h"))
    v["definition"]["outputs"][1]["presentation"]["hidden"] = True
    assert ep.unasked_removals(env(2, [{"op": "remove_output", "output": "h"}]), "add a marker", v) == []


def test_at_the_door_an_add_only_follow_up_that_clears_the_levels_goes_back_for_its_repair(conv, clean_env, model):
    bad = env(2, [{"op": "set_levels", "values": [95]}], reply="Added a 95 line.")
    good = env(2, [{"op": "set_levels", "values": [33, 67, 95]}], reply="Added a 95 line beside 33 and 67.")
    client = model([emits(bad), emits(good)])
    r = conv.converse("add an Extreme regime above 95", user_id="u1", view=_view())
    assert r["ok"] is True and len(client.calls) == 2, r
    assert r["envelope"]["ops"][0]["values"] == [33, 67, 95]
    assert "only ADD" in str(client.calls[1]["messages"][-1])


def test_at_the_door_the_last_attempt_ships_and_says_what_was_taken_away(conv, clean_env, model):
    bad = env(2, [{"op": "set_levels", "values": [95]}], reply="Added a 95 line.")
    model([emits(bad), emits(bad), emits(bad)])
    r = conv.converse("add an Extreme regime above 95", user_id="u1", view=_view())
    assert r["ok"] is True and "envelope:unasked-removal" in (r.get("softened") or []), r
    assert "took away the levels at 33, 67" in r["reply"]
