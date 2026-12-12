"""(2026-12-12, set A volume-007) A SENTENCE UCT ADDS ABOUT ITS OWN CHOICE IS TRUE OF THE BUILD."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc


def _build(*lengths):
    tree = {"type": "series", "name": "close"}
    for n in lengths:
        tree = {"type": "call", "name": "sma", "args": [tree, {"type": "num", "value": n}]}
    return {"disposition": "change", "ops": [{"op": "create", "outputs": [{"key": "a", "tree": tree}]}]}


@pytest.mark.parametrize("qid, choice, lengths, said", [
    ("average_length", "50", (12, 26, 9), False),                      # volume-007: no 50 anywhere in the build
    ("average_length", "50", (50,), True),
    ("breakout_window", "252 (about 52 weeks)", (20,), False), ("breakout_window", "252 (about 52 weeks)", (252,), True)])
def test_a_length_uct_chose_is_said_only_where_the_build_holds_it(qid, choice, lengths, said):
    assert dc.choices_read([(qid, choice)], _build(*lengths)) == ([(qid, choice)] if said else [])


def test_CONTROL_a_choice_that_is_no_number_is_still_said_and_a_change_with_no_formula_keeps_all():
    used = [("cross_meaning", "When the bar closes across it"), ("average_length", "50")]
    assert dc.choices_read(used, _build(50)) == used
    assert dc.choices_read(used, {"ops": [{"op": "set_style", "output": "a"}]}) == used


def test_a_length_held_as_a_setting_counts():
    build = _build(12)
    build["ops"].append({"op": "add_input", "input": {"key": "len", "type": "int", "default": 50}})
    assert dc.choices_read([("average_length", "50")], build) == [("average_length", "50")]
