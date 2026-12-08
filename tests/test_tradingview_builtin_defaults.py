"""⭐⭐ (2026-12-07, built-in parity) A TRADINGVIEW BUILT-IN THE DOOR READS AS A NATIVE FUNCTION IS BUILT AT
TRADINGVIEW'S DEFAULT INPUTS.

"The ALMA indicator", "Hull Moving Average", "Smoothed Moving Average", "Volume Weighted Moving Average" and "Rank
Correlation Index" have no named-library entry: the door reads each as the native function (`alma`, `hma`, `rma`,
`vwma`, `rci`). Before this, a request naming one with no number was ASKED a length (the `average_length` question,
standard 50) and ALMA's offset and sigma were the model's to pick: never TradingView's 9 / 0.85 / 6. Now such a request
is a stated reading (`api/data/door_readings.json`, `builtin_defaults`): built at TradingView's defaults, said, and the
member's own number still wins.

The defaults below are TradingView's published inputs (help-center pages, read 2026-12-07), written here as an
independent table; a capture still grades each function (BUILTIN-CAPTURES-NEEDED.md).
"""
from __future__ import annotations

import math

import pytest

from api.services import ast_interpret
from api.services import call_expansions
from api.services import definition_conversation as dc
from api.services import door_readings

CHART = {"sym": "AAPL", "tf": "D"}

#: TradingView's default inputs, as (function, length, extra arguments), each on the close
TV_DEFAULTS = {
    "tv_builtin_alma": ("alma", 9, (0.85, 6)),
    "tv_builtin_hma": ("hma", 9, ()),
    "tv_builtin_smma": ("rma", 7, ()),
    "tv_builtin_vwma": ("vwma", 20, ()),
    "tv_builtin_rci": ("rci", 10, ()),
}

NAMED = [
    ("Arnaud Legoux Moving Average", "tv_builtin_alma"),
    ("add the ALMA indicator", "tv_builtin_alma"),
    ("arnaud legoux", "tv_builtin_alma"),
    ("Hull Moving Average", "tv_builtin_hma"),
    ("plot the hull ma", "tv_builtin_hma"),
    ("HMA indicator", "tv_builtin_hma"),
    ("Smoothed Moving Average", "tv_builtin_smma"),
    ("add SMMA", "tv_builtin_smma"),
    ("Volume Weighted Moving Average", "tv_builtin_vwma"),
    ("vwma indicator please", "tv_builtin_vwma"),
    ("Rank Correlation Index", "tv_builtin_rci"),
    ("RCI indicator", "tv_builtin_rci"),
]

OWN_NUMBERS = [
    "21 period Hull Moving Average",
    "Hull Moving Average length 21",
    "the hull moving average of 50",
    "ALMA indicator with offset 0.9",
    "Arnaud Legoux Moving Average, sigma 4",
    "a 30 day smoothed moving average",
    "Volume Weighted Moving Average (50)",
    "Rank Correlation Index 26",
]


def ids(words):
    return [r["id"] for r in door_readings.readings(words) if r.get("builtin_defaults")]


def _row(rid):
    return next(r for r in door_readings.load()["readings"] if r["id"] == rid)


@pytest.mark.parametrize("words, rid", NAMED)
def test_a_named_builtin_is_read_at_tradingviews_defaults(words, rid):
    assert ids(words) == [rid]


@pytest.mark.parametrize("words", OWN_NUMBERS)
def test_the_members_own_number_wins(words):
    assert ids(words) == []


@pytest.mark.parametrize("words", ["plot an HMA", "add a vwma", "alma"])
def test_CONTROL_a_bare_function_name_is_not_the_builtin(words):
    """The acronym alone is the native function as before (its length still the member's to give)."""
    assert ids(words) == []


@pytest.mark.parametrize("rid", sorted(TV_DEFAULTS))
def test_each_rows_tree_is_tradingviews_default_call(rid):
    fn, length, extra = TV_DEFAULTS[rid]
    row = _row(rid)
    assert row["builtin_defaults"] == "tradingview"
    call = f"{fn}(close, {', '.join(str(x) for x in (length, *extra))})"
    assert call in row["build"], (call, row["build"])
    tree = row.get("tree")
    if tree is None:                   # `vwma` is an offered call the formula printer does not spell: the build says it
        assert fn == "vwma"
        return
    assert tree["type"] == "call" and tree["name"] == fn
    assert tree["args"][0] == {"type": "series", "name": "close"}
    assert [a["value"] for a in tree["args"][1:]] == [length, *extra]
    assert row["holds"] == [fn]
    assert "default inputs" in row["build"] and "default inputs" in row["said"]


@pytest.mark.parametrize("words", [w for w, _ in NAMED])
def test_no_length_question_is_asked_of_a_named_builtin(words):
    opened = dc.open_questions(dc.understand_turn(words, CHART))
    assert "average_length" not in opened and "average_kind" not in opened, opened


@pytest.mark.parametrize("words", ["a hull moving average", "Hull Moving Average"])
def test_CONTROL_without_the_reading_the_length_would_be_asked(words, monkeypatch):
    """The question this rail keeps closed is a real one: with the readings file empty the door asks the length."""
    monkeypatch.setattr(door_readings, "readings", lambda message, vocabulary=None: [])
    assert "average_length" in dc.open_questions(dc.understand_turn(words, CHART))


def test_the_turn_hands_the_assistant_the_default_call():
    note = door_readings.turn_notes("Arnaud Legoux Moving Average")["stated_readings"]
    assert len(note) == 1 and "alma(close, 9, 0.85, 6)" in note[0]["build"]


def _walk(n=120, seed=7):
    import random
    rnd = random.Random(seed)
    bars, c = [], 100.0
    for i in range(n):
        c *= 1 + rnd.uniform(-0.02, 0.02)
        bars.append({"o": c, "h": c * 1.01, "l": c * 0.99, "c": c, "v": 1000.0 + 10 * i})
    return bars


def test_the_alma_row_draws_tradingviews_alma_by_hand():
    """The ALMA at 9 / 0.85 / 6 worked by hand (TradingView's `ta.alma`: m = offset x (length - 1), s = length / sigma,
    weights exp(-(i - m)^2 / (2 s^2)) with i = 0 the OLDEST bar of the window), against what the engine draws."""
    bars = _walk()
    got = ast_interpret.interpret(call_expansions.expand_calls(_row("tv_builtin_alma")["tree"]), bars)
    c = [b["c"] for b in bars]
    n, m, s = 9, 0.85 * 8, 9 / 6
    w = [math.exp(-((i - m) ** 2) / (2 * s * s)) for i in range(n)]
    for t in range(n - 1, len(bars)):
        want = sum(w[i] * c[t - n + 1 + i] for i in range(n)) / sum(w)
        assert math.isclose(got[t], want, rel_tol=1e-9), (t, got[t], want)


def test_the_smma_row_is_wilders_smoothing_by_hand():
    bars = _walk()
    got = ast_interpret.interpret(call_expansions.expand_calls(_row("tv_builtin_smma")["tree"]), bars)
    c = [b["c"] for b in bars]
    prev = sum(c[:7]) / 7
    assert math.isclose(got[6], prev, rel_tol=1e-9)
    for t in range(7, len(c)):
        prev = (prev * 6 + c[t]) / 7
        assert math.isclose(got[t], prev, rel_tol=1e-9), t
