"""(2026-12-11, dev set A, fix lane U) An engine bound is never named as a setting in the reply.

event_memory-010's reply said "You can change these in the indicator's settings: accum length 900"; session_seasonal-023's
only setting read "valuewhen length 300". A running value's warm-up and valuewhen's search bound are the engine's: the
settings never list them (derivedSettings.runningValueOwns / searchBound), so neither does the reply."""
from api.services import reply_voice_shape as rvs

TREE_ACCUM = {"type": "call", "name": "accum", "args": [
    {"type": "op", "name": "/", "args": [{"type": "num", "value": 0}, {"type": "num", "value": 0}]},
    {"type": "call", "name": "sma", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 20}]},
    {"type": "num", "value": 900}]}
TREE_VW = {"type": "call", "name": "valuewhen", "args": [
    {"type": "series", "name": "sessionfirst"}, {"type": "series", "name": "close"}, {"type": "num", "value": 300}]}


def _create(tree):
    return {"ops": [{"op": "create", "name": "x", "outputs": [{"key": "v", "tree": tree}]}]}


def test_THE_CASE_accum_warmup_is_not_a_setting_but_the_average_inside_is():
    items = rvs.settings_items("formula", _create(TREE_ACCUM))
    assert not any("accum" in i for i in items), items
    assert any("SMA length 20" == i for i in items), items          # CONTROL: a real window inside it still is


def test_THE_CASE_valuewhen_search_bound_is_not_a_setting():
    assert rvs.settings_items("formula", _create(TREE_VW)) == []


def test_CONTROL_barssince_window_is_still_a_setting():
    tree = {"type": "call", "name": "barssince", "args": [{"type": "series", "name": "sessionfirst"}, {"type": "num", "value": 20}]}
    assert rvs.settings_items("formula", _create(tree)) == ["barssince length 20"]
