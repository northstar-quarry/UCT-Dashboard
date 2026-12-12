"""⭐⭐ (2026-12-12, fix lane G) EVERY ASKED PART IS BUILT, ON THE FORMULA LANE (`door_formula_parts`): the model's own
declared list against the patch's structure. Synthetic patches; every model call is scripted."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import door_formula_parts as fp
from tests.test_p2_truth_server import CLOSE, _B, call, conv, emits, empty_view, env, model, num, op  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

FAST = {"key": "fast", "label": "20 EMA", "tree": call("ema", CLOSE, num(20))}
SLOW = {"key": "slow", "label": "50 EMA", "tree": call("ema", CLOSE, num(50))}
ASK = "Plot the 20 EMA and the 50 EMA on the chart"
REPLY = "The 20 EMA and the 50 EMA are drawn on the price chart."


def patch(*outputs, parts=None, ops=(), reply=REPLY):
    e = env(0, [{"op": "create", "name": "EMAs", "placement": "price", "outputs": list(outputs)}, *ops], reply=reply)
    return {**e, **({"parts": parts} if parts is not None else {})}


def part(name, shown="line", *outputs, **kw):
    return {"part": name, "shown": shown, "outputs": list(outputs), **kw}


BOTH = [part("20 EMA", "line", "fast"), part("50 EMA", "line", "slow")]
LEFT = [BOTH[0], part("50 EMA", "not_shown", reason="later")]


def names(parts, envelope):
    return [p["part"] for p in fp.unbuilt(parts, envelope)]


# ── the list against the ops (pure) ──

@pytest.mark.parametrize("p", [
    part("50 EMA", "not_shown"), part("50 EMA", "not_shown", reason="later"),
    part("50 EMA", "line", "slow"),                                            # no such output
    part("the cross", "marker", "fast"), part("the trend", "background", "fast"),
    part("the levels", "table"), part("the cross", "alert", "fast"),
])
def test_A_PART_THE_PATCH_DOES_NOT_SHOW(p):
    assert names([p], patch(FAST)) == [p["part"]]


def test_A_LINE_WHOSE_OUTPUT_IS_HIDDEN_is_not_drawn():
    assert names(BOTH, patch(FAST, {**SLOW, "hidden": True})) == ["50 EMA"]
    assert names(BOTH, patch(FAST, SLOW, ops=[{"op": "set_style", "output": "slow", "hidden": True}])) == ["50 EMA"]


@pytest.mark.parametrize("p, ops", [
    (part("20 EMA", "line", "fast"), []),
    (part("trend score", "value", "nowhere"), []),                             # a legend number is never a missing line
    (part("length", "setting"), []),
    (part("zero line", "level", "zero"), []),                                  # a level is named by the model's own word
    (part("tick count", "not_shown", reason="data_not_held"), []),
    (part("my custom glyph", "not_shown", reason="cannot_be_drawn"), []),      # the registry says nothing: believed
    (part("the cross", "marker", "fast"), [{"op": "set_marker", "output": "fast"}]),
    (part("the trend", "background", "fast"), [{"op": "set_paint", "output": "fast", "channel": "bgcolor"}]),
    (part("the levels", "table"), [{"op": "set_table", "cells": []}]),
    (part("the cross", "alert", "fast"), [{"op": "request_alert", "output": "fast"}]),
])
def test_CONTROLS_a_shown_part_a_value_and_a_true_limit(p, ops):
    assert names([p], patch(FAST, ops=ops)) == []


def test_A_LIMIT_the_registry_proves_false_is_not_one(monkeypatch):
    from api.services import capability_registry as cr
    monkeypatch.setattr(cr, "claims", lambda text, lane: [{"verdict": cr.FALSE_LIMIT}])
    assert names([part("a table", "not_shown", reason="cannot_be_drawn")], patch(FAST)) == ["a table"]


def test_THE_LIST_IS_THE_MODELS_ONLY():
    assert dc.anthropic_tool()["input_schema"]["properties"]["parts"] is fp.FIELD
    assert "parts" not in dc.composed_schema()["properties"]                   # never the browser's contract
    rest, parts = fp.take(patch(FAST, parts=[*BOTH, "junk", {"part": "", "shown": "line"}, {"part": "x", "shown": "spiral"}]))
    assert "parts" not in rest and parts == BOTH
    assert fp.take({"ops": []}) == ({"ops": []}, []) and fp.take(None) == (None, [])


# ── the door ──

def _ask(conv):
    return conv.converse(ASK, user_id="u1", view=empty_view(0), chart={"sym": "NVDA", "tf": "D"}, admin=True)


def _keys(r):
    return [o["key"] for o in r["envelope"]["ops"][0]["outputs"]]


def test_THE_DOOR_sends_a_left_out_part_back_once_and_ships_the_build_that_has_it(conv, clean_env, model):
    client = model([emits(patch(FAST, parts=LEFT, reply="The 20 EMA is drawn.")), emits(patch(FAST, SLOW, parts=BOTH))])
    r = _ask(conv)
    assert r["ok"] and len(client.calls) == 2 and _keys(r) == ["fast", "slow"] and "parts" not in r["envelope"]
    assert "`50 EMA` (it was left out, and no limit stops it)" in str(client.calls[1]["messages"])


@pytest.mark.parametrize("second", [
    patch(FAST, parts=LEFT, reply="Still only the 20 EMA."),                   # no better
    patch(SLOW, parts=[part("50 EMA", "line", "slow")]),                       # it lost the output that was there
    patch(FAST, SLOW),                                                          # no list: nothing shows it is better
    {"nonsense": True},                                                         # refused by another gate
])
def test_A_REPAIR_THAT_IS_NOT_BETTER_never_replaces_the_good_build(conv, clean_env, model, second):
    client = model([emits(patch(FAST, parts=LEFT, reply="The 20 EMA is drawn.")), emits(second)])
    r = _ask(conv)
    assert r["ok"] and len(client.calls) == 2 and _keys(r) == ["fast"] and r["reply"].startswith("The 20 EMA is drawn.")


def test_A_COMPLETE_LIST_or_none_costs_no_call(conv, clean_env, model):
    for parts in (BOTH, None):
        client = model([emits(patch(FAST, SLOW, parts=parts))])
        assert _ask(conv)["ok"] and len(client.calls) == 1
