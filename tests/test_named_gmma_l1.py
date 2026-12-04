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
    # no other entry has lines of one shape but the Williams Alligator (2026-12-03): its jaw, teeth and lips are each a
    # shifted Wilder average of the midpoint, so one of them alone is no Alligator, the ribbon rule's own reading
    assert [e["id"] for e in ni.entries() if ni.twin_keys(e)] == ["guppy_multiple_moving_average", "williams_alligator"]
    assert ni.twin_keys(ni.entry("williams_alligator")) == {"jaw", "teeth", "lips"}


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


# ── ⛔ review of #3677 (2026-12-02): exactly twelve lines are bound, and only whole lines ────────────────────────────

KEYS = [o["key"] for o in GMMA["outputs"]]


def cross(a, b):
    return {"type": "call", "name": "crossOver", "args": [a, b]}


def test_an_extra_ema_before_or_after_the_ribbon_stays_a_plain_ema():
    # the order rule used to run past the twelfth line and bind the extra one as line 1 again ("EMA 3" on a 200)
    for extra_at in (0, 12):
        lines = [ema(n) for n in LENGTHS]
        lines.insert(extra_at, ema(200))
        want = list(KEYS)
        want.insert(extra_at, None)
        assert ni.ribbon_lines(lines, GMMA) == want, extra_at
    # a moved line inside the twelve keeps its place with the extra EMA beside it
    moved = [200, 6] + LENGTHS[1:]
    assert ni.ribbon_lines([ema(n) for n in moved], GMMA) == [None] + KEYS
    # fewer than twelve: none is bound
    assert ni.ribbon_lines([ema(n) for n in LENGTHS[:11]], GMMA) == [None] * 11
    # the order rule itself never binds a thirteenth line
    taken: set = set()
    bound = [ni.whole_output(ema(n), GMMA, (), taken, ribbon=True) for n in LENGTHS + [200]]
    assert bound[-1] is None and [o["key"] for o, _ in bound[:-1]] == KEYS


def test_the_door_binds_the_twelve_beside_an_extra_ema_and_says_their_own_numbers(conv, clean_env, model):
    for extra_at in (0, 12):
        outputs = [{"key": f"l{i}", "tree": ema(n)} for i, n in enumerate(LENGTHS)]
        outputs.insert(extra_at, {"key": "extra", "tree": ema(200)})
        patch = env(0, [{"op": "create", "name": GMMA["name"], "placement": "overlay", "outputs": outputs}])
        # ONE note, on the first BOUND line: had the extra EMA been bound as line 1 the note would sit on it. (Its text
        # cannot show which numbers were bound: twelve numbers put it past SENTENCE_MAX and `member_sentence` drops them.)
        (note,) = conv.named_notes(patch, empty_view(0), [GMMA])
        assert note["output"] == "l0", (extra_at, note)
        # ... and the numbers the note was built from are the twelve lines' own, each on its own output
        found = conv._named_outputs(patch, empty_view(0), [GMMA])
        assert [(k, v) for k, _e, v in found] == [(f"l{i}", {key: float(n)}) for i, (key, n) in enumerate(zip(KEYS, LENGTHS))]


def test_an_ema_inside_another_line_is_never_one_of_the_ribbons_lines(conv, clean_env, model):
    # a signal line holding EMAs of the close, before and after the twelve: the ribbon is read over whole lines only
    signal = cross(ema(3), ema(30))
    lines = [signal] + [ema(n) for n in LENGTHS] + [signal]
    assert ni.ribbon_lines(lines, GMMA) == [None] + KEYS + [None]
    outputs = [{"key": f"o{i}", "tree": t} for i, t in enumerate(lines)]
    patch = env(0, [{"op": "create", "name": GMMA["name"], "placement": "overlay", "outputs": outputs}])
    found = conv._named_outputs(patch, empty_view(0), [GMMA])
    assert [(k, v) for k, _e, v in found] == [(f"o{i + 1}", {key: float(n)}) for i, (key, n) in enumerate(zip(KEYS, LENGTHS))]


def test_the_line_labels_carry_no_number_a_member_can_move():
    # the legend said "EMA 3" for line 1 after a member moved it to 6
    assert [o["label"] for o in GMMA["outputs"]] == [f"{g} EMA {i}" for g in ("Short-term", "Long-term") for i in range(1, 7)]


# ── ⛔ re-review of #3677 (2026-12-02): WHICH lines are the ribbon is chosen in order, not as a run ────────────────────
# The SAME probes are held by the window (`checkedLibrary.test.js`, "which lines are the ribbon"): one list, two halves.

RIBBON_PROBES = [
    # (lengths of the EMA-of-close lines, in order; the output each is bound to, None for a plain EMA)
    ([3, 5, 8, 10, 12, 15, 20, 30, 35, 40, 45, 50, 60], KEYS[:6] + [None] + KEYS[6:]),     # an extra EMA 20 INSIDE
    ([200] + [n + 1 for n in LENGTHS], [None] * 13),                                        # retuned, extra: no telling
    ([n + 1 for n in LENGTHS], KEYS),                                                       # retuned, exactly twelve
    ([200, 6] + LENGTHS[1:], [None] + KEYS),                                                # a tie: the run without a gap
    ([3, 3] + LENGTHS[1:], [None] + KEYS),                                                  # a tie: fewest skipped
]


def test_which_lines_are_the_ribbon_is_chosen_in_order_on_the_most_defaults():
    for lengths, want in RIBBON_PROBES:
        assert ni.ribbon_lines([ema(n) for n in lengths], GMMA) == want, lengths
    # the choice itself, on bare fits: in order, fewest skipped, earliest; none with extra lines and no default
    assert ni.ribbon_choice(4, 2, lambda i, j: (i, j) in {(0, 0), (3, 1)}) == [0, 3]
    assert ni.ribbon_choice(4, 2, lambda i, j: False) is None
    assert ni.ribbon_choice(3, 1, lambda i, j: i > 0) == [1]                   # an equal tie: the earliest
    assert ni.ribbon_choice(2, 2, lambda i, j: False) == [0, 1]
    assert ni.ribbon_choice(1, 2, lambda i, j: True) is None
