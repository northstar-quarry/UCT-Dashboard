"""E1 item 3 (2026-12-02): single-state recursion -- the Python lane and where the door sends what stays refused.

The engine's safe single-state recursion is `accum(seed, update, warmup)` with `self` = the PREVIOUS bar's running value.
Heikin Ashi's open halves its start's error every step, so with a warm-up of 64 the windowed restart IS the full
recursion to double precision. This file holds the Python lane to the hand-written recursion, proves no look-ahead,
and pins where the door sends what a formula cannot hold: a nested `accum` is refused `unsupported:running-value`,
a gate the door hands to the script lane, and Heikin Ashi CANDLES are a held name that needs a script.
The JS twin: `app/src/components/chart/engine/__tests__/recursionHeikinAshi.test.js`.

Run ONLY this file:  python -m pytest tests/test_recursion_heikin_ashi.py -q
"""
from __future__ import annotations

import math

import pytest

from api.services import ast_interpret
from api.services import definition_conversation as dcv
from api.services import named_indicators

N, W = 300, 64
BARS = []
for i in range(N):
    c = 100 + 15 * math.sin(i / 11) + 0.04 * i + 2 * math.cos(i / 2.3)
    o = c + 1.5 * math.sin(i * 1.7)
    BARS.append({"t": 1_700_000_000 + i * 86400, "o": o, "h": max(o, c) + 1 + (i % 5) * 0.2,
                 "l": min(o, c) - 1 - (i % 3) * 0.3, "c": c, "v": 1000.0})

S = lambda n: {"type": "series", "name": n}  # noqa: E731
num = lambda v: {"type": "num", "value": v}  # noqa: E731
op = lambda name, *a: {"type": "op", "name": name, "args": list(a)}  # noqa: E731
call = lambda name, *a: {"type": "call", "name": name, "args": list(a)}  # noqa: E731
HA_CLOSE = op("/", op("+", op("+", op("+", S("open"), S("high")), S("low")), S("close")), num(4))


def ha_open(warmup):
    seed = op("/", op("+", S("open"), S("close")), num(2))
    update = op("/", op("+", S("self"), {"type": "offset", "value": 1, "args": [HA_CLOSE]}), num(2))
    return call("accum", seed, update, num(warmup))


def run(tree, bars=BARS):
    return [float("nan") if x is None else x for x in ast_interpret.interpret(tree, bars, {})]


def by_hand():
    out = [(BARS[0]["o"] + BARS[0]["c"]) / 2]
    for i in range(1, N):
        p = BARS[i - 1]
        out.append((out[-1] + (p["o"] + p["h"] + p["l"] + p["c"]) / 4) / 2)
    return out


def test_the_python_lane_is_the_full_recursion_on_every_bar_it_draws():
    got, want = run(ha_open(W)), by_hand()
    drawn = [i for i, v in enumerate(got) if math.isfinite(v)]
    assert len(drawn) >= N - W - 1
    assert all(abs(got[i] - want[i]) < 1e-9 for i in drawn)


def test_control_a_short_warm_up_is_not_the_recursion():
    got, want = run(ha_open(2)), by_hand()
    assert max(abs(g - w) for g, w in zip(got, want) if math.isfinite(g)) > 1e-3


def test_no_look_ahead():
    whole = run(ha_open(W))
    for i in range(0, N, 9):
        upto = run(ha_open(W), BARS[: i + 1])
        assert (math.isnan(upto[i]) and math.isnan(whole[i])) or upto[i] == whole[i], i


def test_the_door_takes_one_running_value():
    dcv._check_tree("probe", ha_open(W))


def test_a_nested_running_value_is_refused_and_handed_to_the_script_lane():
    nested = call("accum", S("close"), op("+", S("self"), ha_open(W)), num(W))
    with pytest.raises(dcv._Refused) as e:
        dcv._check_tree("probe", nested)
    assert e.value.gate == dcv.RUNNING_VALUE_GATE
    assert dcv.RUNNING_VALUE_GATE in dcv.SCRIPT_LANE_GATES


def test_heikin_ashi_candles_are_a_held_name_that_needs_a_script():
    held = {h["id"]: h for h in named_indicators.held_names()}
    assert "heikin_ashi" in held and held["heikin_ashi"].get("needs_script")
