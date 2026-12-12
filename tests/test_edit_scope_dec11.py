"""(2026-12-11, set A edit categories down 10-13 points) AN EDIT CHANGES ONLY WHAT IT NAMED.

edit_followup-005: "make the squares bigger" also added a clause, and the squeeze-off marks fell from 217 to 4.
long_conversation-005: a looks follow-up added an onset clause nobody asked for. multi_part-004: "switch the base to the
21 EMA" also moved the levels to 2 and 3. The patch is read as the aspects it changes (`edit_preserve.OP_ASPECT`); a
looks ask changes no computation, and a level moves only when the words name a level or its new number
(`edit_preserve.unasked_changes`). The formula lane sends such a patch back for its one repair, in the same gate as an
unasked removal (`check_unasked_removals`).
"""
from __future__ import annotations

import pytest

from api.services import edit_preserve as ep
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CLOSE = {"type": "series", "name": "close"}
CLAUSE = {"op": "add_clause", "output": "sq", "join": "and",
          "tree": {"type": "op", "name": ">", "args": [CLOSE, num(1)]}}
BIGGER = {"op": "set_marker", "output": "sq", "size": "large"}


def _view(levels=(), keys=("sq", "osc")):
    v = view(2, [out(k, call("sma", CLOSE, num(20)), label=k) for k in keys])
    v["definition"]["levels"] = list(levels)
    return v


def test_THE_FINDING_a_looks_ask_that_changes_a_computation_reaches_past_its_ask():
    got = ep.unasked_changes(env(2, [BIGGER, CLAUSE]), "make the squares bigger", _view())
    assert got == ["how 'sq' is computed (add_clause)"]


@pytest.mark.parametrize("message", ["only mark the first bar of each squeeze", "make them fire when close is above 1",
                                     "bigger squares, and only on the first bar"])
def test_CONTROL_words_that_reach_the_computation_may_change_it(message):
    assert ep.unasked_changes(env(2, [BIGGER, CLAUSE]), message, _view()) == []


def test_CONTROL_a_looks_ask_answered_with_looks_alone_changes_nothing_unasked():
    assert ep.unasked_changes(env(2, [BIGGER]), "make the squares bigger", _view()) == []
    assert ep.unasked_changes(env(2, [{"op": "set_style", "output": "osc", "style": "line"}]),
                              "make it a line instead of a histogram", _view()) == []


def test_THE_FINDING_an_edit_that_moves_levels_its_words_never_named():
    got = ep.unasked_changes(env(2, [{"op": "set_levels", "values": [2, 3]}]), "switch the base to the 21 EMA",
                             _view(levels=(1.5, 2.5)))
    assert got == ["the levels (1.5, 2.5 became 2, 3)"]


@pytest.mark.parametrize("message", ["move the levels to 2 and 3", "put the threshold at 3", "use 2 and 3 instead",
                                     "add guide lines at 2 and 3"])
def test_CONTROL_words_that_name_a_level_or_its_number_may_move_it(message):
    assert ep.unasked_changes(env(2, [{"op": "set_levels", "values": [2, 3]}]), message, _view(levels=(1.5, 2.5))) == []


def test_CONTROL_a_first_build_has_nothing_to_keep():
    first = env(1, [BIGGER, CLAUSE, {"op": "set_input", "input": {"key": "len", "default": 20}}])
    assert ep.unasked_changes(first, "make the squares bigger", empty_view()) == []


def test_at_the_door_an_edit_past_its_ask_goes_back_for_its_repair(conv, clean_env, model):
    bad = env(2, [{"op": "set_levels", "values": [2, 3]}], reply="Switched the base.")
    good = env(2, [{"op": "set_levels", "values": [1.5, 2.5]}], reply="Switched the base.")
    client = model([emits(bad), emits(good)])
    r = conv.converse("switch the base to the 21 EMA", user_id="u1", view=_view(levels=(1.5, 2.5)))
    assert r["ok"] is True and len(client.calls) == 2, r
    assert "changes ONLY what was asked" in str(client.calls[1]["messages"][-1])


def test_at_the_door_the_last_attempt_ships_and_says_what_else_changed(conv, clean_env, model):
    bad = env(2, [{"op": "set_levels", "values": [2, 3]}], reply="Switched the base.")
    model([emits(bad), emits(bad), emits(bad)])
    r = conv.converse("switch the base to the 21 EMA", user_id="u1", view=_view(levels=(1.5, 2.5)))
    assert r["ok"] is True and "envelope:unasked-removal" in (r.get("softened") or []), r
    assert "also altered the levels (1.5, 2.5 became 2, 3)" in r["reply"]
