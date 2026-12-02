"""⭐ LANE L1 part 3 (2026-12-01): GUPPY'S MULTIPLE MOVING AVERAGE, and the recognizer's rule for lines of one shape.

Guppy's ribbon is twelve exponential averages of the close (StockCharts ChartSchool: "The short-term EMA ribbon includes
the 3, 5, 8, 10, 12, and 15-day EMAs", "The long-term EMA ribbon comprises 30, 35, 40, 45, 50, and 60-day EMAs"). With
the output cap at 16 (lane E1, #3655) it is ONE checked entry of twelve lines.

Every line is `ema(close, n)`, so a line IS each of the twelve outputs with a different number, and the recognizer's
first-found rule read the 5, 8, 10 ... lines all as line 1. Now, in the door (`named_indicators.ribbon_whole` / `bind`)
and in the window (`checkedLibrary.js::ribbonContext` / `partAt`):

* such lines count as the entry only when the formula holds the WHOLE ribbon (an EMA 10 or an EMA 50 is not Guppy's);
* and each is then bound by its ORDER among the formula's lines (a member who moves line 2 onto line 3's length still
  has line 2).
"""
from __future__ import annotations

from api.services import named_indicators as ni
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "NVDA", "tf": "D"}
GMMA = ni.entry("guppy_multiple_moving_average")
LENGTHS = [p["default"] for p in GMMA["params"]]


def ema(n):
    return {"type": "call", "name": "ema", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": n}]}


def test_the_entry_is_guppys_twelve_from_the_page_read():
    assert LENGTHS == [3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60]
    assert [o["formula"] for o in GMMA["outputs"]] == [f"ema(close, {{{p['key']}}})" for p in GMMA["params"]]
    pub = GMMA["evidence"]["published"]
    assert pub["by"] == "Daryl Guppy" and "3, 5, 8, 10, 12, and 15-day EMAs" in pub["says"]
    assert "30, 35, 40, 45, 50, and 60-day EMAs" in pub["says"] and pub["url"].startswith("https://chartschool.stockcharts.com/")
    assert ni.twin_keys(GMMA) == {o["key"] for o in GMMA["outputs"]}
    # no other entry has lines of one shape: the rule changes nothing else
    assert [e["id"] for e in ni.entries() if ni.twin_keys(e)] == ["guppy_multiple_moving_average"]


def test_a_lone_ema_or_a_few_is_not_guppys_indicator():
    for trees in ([ema(8)], [ema(10), ema(50)], [ema(n) for n in LENGTHS[:6]]):
        assert ni.held(trees, GMMA) == [], trees
        assert not ni.ribbon_whole(trees, GMMA)
    assert ni.whole_output(ema(8), GMMA) is None


def test_the_whole_ribbon_is_held_and_each_line_is_bound_by_its_order():
    trees = [ema(n) for n in LENGTHS]
    assert ni.ribbon_whole(trees, GMMA)
    assert {k for _i, k, _v in ni.held(trees, GMMA)} == {o["key"] for o in GMMA["outputs"]}
    taken: set = set()
    bound = [ni.whole_output(t, GMMA, (), taken, ribbon=True) for t in trees]
    assert [o["key"] for o, _ in bound] == [o["key"] for o in GMMA["outputs"]]
    assert [list(v.values())[0] for _o, v in bound] == LENGTHS
    # line 2 moved onto line 3's length is still line 2 (by length it would have been read as line 3)
    moved = list(LENGTHS)
    moved[1] = 8
    taken = set()
    bound = [ni.whole_output(ema(n), GMMA, (), taken, ribbon=True) for n in moved]
    assert [(o["key"], v) for o, v in bound[:3]] == [("short1", {"short1": 3.0}), ("short2", {"short2": 8.0}),
                                                     ("short3", {"short3": 8.0})]


def test_the_door_names_the_entry_and_says_one_sentence_for_the_ribbon(conv, clean_env, model):
    for words in ("Add the GMMA", "add guppy multiple moving average", "add the Guppy moving averages"):
        r = conv.understand_turn(words, CHART)
        assert r["refusal"] is None and [e["id"] for e in r["named"]] == ["guppy_multiple_moving_average"], words
    outputs = [{"key": o["key"], "label": o["label"], "tree": ema(n)} for o, n in zip(GMMA["outputs"], LENGTHS)]
    patch = env(0, [{"op": "create", "name": GMMA["name"], "placement": "overlay", "outputs": outputs}])
    found = conv._named_outputs(patch, empty_view(0), [GMMA])
    assert [(k, v) for k, _e, v in found] == [(o["key"], {o["key"]: float(n)}) for o, n in zip(GMMA["outputs"], LENGTHS)]
    conv.check_named(patch, empty_view(0), [GMMA])                    # the ribbon whole is the checked formula
    # the member is told ONCE, on the first line, never twelve times
    (note,) = conv.named_notes(patch, empty_view(0), [GMMA])
    assert note["output"] == "short1" and "Guppy Multiple Moving Average" in note["text"]
    # ... and one EMA under the name is not
    one = env(0, [{"op": "create", "name": "x", "placement": "overlay", "outputs": [{"key": "a", "tree": ema(8)}]}])
    try:
        conv.check_named(one, empty_view(0), [GMMA])
        raise AssertionError("one EMA passed as Guppy's ribbon")
    except conv._Refused as caught:
        assert caught.gate == conv.NAMED_GATE
