"""TWO LINES OF A CHECKED INDICATOR SET EQUAL BY THE MEMBER ARE THE BUILD ASKED FOR (2026-12-04, capability matrix C0226).

"guppy moving averages with short-term ema 1 length 8, short-term ema 2 length 3, short-term ema 3 length 4, ... short-term
ema 6 length 4, ..." -- the model built exactly that, and the one-line-under-two-names rule refused it: Short-term EMA 3
and Short-term EMA 6 were both ema(close, 4). The repair then broke the build and the member was refused. A checked
indicator's lines are separate parameters; `check_named` holds every number to them, so the exemption cannot let a
collapsed line through. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ASK = ("guppy moving averages with short-term ema 1 length 8, short-term ema 2 length 3, short-term ema 3 length 4, "
       "short-term ema 4 length 15, short-term ema 5 length 31, short-term ema 6 length 4, long-term ema 1 length 5, "
       "long-term ema 2 length 32, long-term ema 3 length 45, long-term ema 4 length 78, long-term ema 5 length 92, "
       "long-term ema 6 length 93")
LENGTHS = [("short", [8, 3, 4, 15, 31, 4]), ("long", [5, 32, 45, 78, 92, 93])]


def ema(n):
    return {"type": "call", "name": "ema", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": n}]}


def guppy_create():
    outputs = [{"key": f"{side}{i}", "label": f"{side.capitalize()}-term EMA {i}", "tree": ema(n)}
               for side, ns in LENGTHS for i, n in enumerate(ns, 1)]
    return {"op": "create", "name": "Guppy Multiple Moving Average", "placement": "price", "primary": "short1",
            "outputs": outputs}


def test_THE_CASE_C0226_the_rule_lets_the_members_equal_lengths_stand():
    dc.check_same_line_twice({"disposition": "change", "ops": [guppy_create()]})


def test_THE_CASE_C0226_end_to_end_built_on_the_first_answer(conv, clean_env, model):
    client = model([emits(env(0, [guppy_create()]))])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart={"sym": "SPY", "tf": "D"}, admin=True)
    assert r.get("ok") is True, (r.get("gate"), r.get("reason"), r.get("diagnostic"))
    assert len(client.calls) == 1


def test_CONTROL_lines_of_no_checked_indicator_are_still_one_line_twice():
    op = {"op": "create", "name": "AVWAPs", "placement": "price", "primary": "v1",
          "outputs": [{"key": "v1", "label": "AVWAP from last", "tree": ema(4)},
                      {"key": "v2", "label": "AVWAP from 2nd-last", "tree": ema(4)}]}
    with pytest.raises(Exception) as e:
        dc.check_same_line_twice({"disposition": "change", "ops": [op]})
    assert getattr(e.value, "gate", None) == "envelope:same-line-twice", vars(e.value)
    assert dc._one_named_indicators_lines({"short-term ema 3", "short-term ema 6"}) is True
    assert dc._one_named_indicators_lines({"short-term ema 3", "avwap from last"}) is False
