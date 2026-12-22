"""A BIG ASK THAT FITS ONE ANSWER IS BUILT WHOLE (2026-12-21, set N: two nine-part ideas lost a row or a detector to the
seven-part rule on 42 of 48 samples). The parts are weighed, not counted (`whole_ask.cost`); the heavy ask the rule was
written for, a short clock and the kill switch keep the seven."""
from __future__ import annotations

import pytest

from api.services import output_budget as ob
from api.services import whole_ask as wa
from tests.test_door_big_ask import BIG

ROWS = ("A scorecard table for this stock with a row for trend, momentum, tightness, volume dry-up, ADR, relative volume, "
        "dollar volume and distance from the 50 day, and a setting to hide each row")
SETUP = ("Swing setups on the daily: box the tight 5 bar ranges, arrow the breakout bar, flag pullbacks to the 21 EMA, grade "
         "the trend off the 21, 50, 150 and 200 averages, and put entry, stop, target and shares in a table")
LEVELS = ("Draw a grid from the first close of the year with lines at +10, +20, +30, +40, -10, -20, -30 and -40 percent, "
          "each one labelled with its price")
SMALL = "Plot the 21 EMA and shade the background when price is above it"
WHOLE, CAPPED = "BUILD EVERY ONE IN THIS ANSWER", f"Build AT MOST {ob.BIG_ASK_BUILT_NOW}"


@pytest.fixture(autouse=True)
def _default_switch(monkeypatch):
    monkeypatch.delenv(wa.WHOLE_ENV, raising=False)


@pytest.mark.parametrize("ask", [ROWS, SETUP, LEVELS])
def test_a_big_ask_of_short_rows_lengths_or_levels_is_built_whole(ask):
    assert ob.big_ask(ask) and wa.cost(ask) <= wa.WHOLE_MAX_COST and wa.fits(ask, 60)
    told = ob.budget_text(ask)
    assert WHOLE in told and CAPPED not in told and f"ABOUT {ob.parts_asked(ask)} PARTS" in told
    # the writer keeps both ways out, and the token budget is still said
    assert "`later`" in told and "`not_built`" in told and "OUTPUT BUDGET" in told


def test_CONTROL_the_seventeen_indicator_line_keeps_the_seven_part_rule():
    assert ob.big_ask(BIG) and wa.cost(BIG) > wa.WHOLE_MAX_COST and not wa.fits(BIG, 60)
    told = ob.budget_text(BIG)
    assert CAPPED in told and WHOLE not in told


@pytest.mark.parametrize("value", ["off", "0", "false", "NO", " Off "])
def test_CONTROL_the_kill_switch_puts_every_big_ask_back_on_the_seven(monkeypatch, value):
    monkeypatch.setenv(wa.WHOLE_ENV, value)
    for ask in (ROWS, SETUP, LEVELS):
        told = ob.budget_text(ask)
        assert not wa.fits(ask, 60) and CAPPED in told and WHOLE not in told


@pytest.mark.parametrize("value", ["on", "1", "", "anything"])
def test_any_other_value_of_the_switch_leaves_it_on(monkeypatch, value):
    monkeypatch.setenv(wa.WHOLE_ENV, value)
    assert wa.fits(ROWS, 60)


def test_CONTROL_a_call_with_a_short_clock_keeps_the_seven(monkeypatch):
    assert wa.fits(ROWS, wa.WHOLE_MIN_CALL_S) and not wa.fits(ROWS, wa.WHOLE_MIN_CALL_S - 1)
    monkeypatch.setattr(ob, "call_seconds", lambda: 30.0)
    told = ob.budget_text(ROWS)
    assert CAPPED in told and WHOLE not in told
    monkeypatch.setattr(ob, "call_seconds", lambda: 60.0)
    assert WHOLE in ob.budget_text(ROWS)


def test_CONTROL_an_ask_under_the_big_ask_line_gets_neither_note():
    assert not ob.big_ask(SMALL) and not wa.fits(SMALL, 60)
    told = ob.budget_text(SMALL + ", and mark each cross")
    assert WHOLE not in told and CAPPED not in told


def test_CONTROL_pasted_code_is_still_a_port():
    pine = ('//@version=5\nindicator("x", overlay=true)\na = ta.ema(close, 10)\nb = ta.ema(close, 20)\nplot(a)\nplot(b)\n'
            "plot(ta.sma(close, 50))\nplot(ta.sma(close, 100))\nplot(ta.sma(close, 200))\nplot(ta.sma(close, 30))\nplot(ta.sma(close, 40))\nplot(ta.sma(close, 60))\n")
    assert ob.pasted_code(pine) and ob.parts_asked(pine) >= ob.BIG_ASK_PARTS and not wa.fits(pine, 60)
    assert WHOLE not in ob.budget_text(pine) and CAPPED not in ob.budget_text(pine)


@pytest.mark.parametrize("piece, weighs", [
    ("50", 0.0), (" 150 ", 0.0), ("+20%", 0.0), ("-40 percent", 0.0), ("10 to 20 bars", 0.0), ("", 0.0), (" . ", 0.0),
    (None, 0.0), ("momentum", wa.ITEM_COST), ("dollar volume", wa.ITEM_COST), ("20 EMA", wa.ITEM_COST),
    ("200 day averages", wa.ITEM_COST), ("arrow the breakout bar", wa.PART_COST),
    ("flag pullbacks to the 21 EMA", wa.PART_COST), ("a setting to hide each row", wa.PART_COST)])
def test_a_piece_weighs_nothing_as_a_value_half_as_a_short_name_and_one_as_a_part(piece, weighs):
    assert wa.piece_cost(piece) == weighs


def test_the_weight_of_an_ask_is_the_sum_of_its_pieces_and_a_bracket_is_never_cut():
    assert wa.cost("") == 0.0 and wa.cost(None) == 0.0
    assert wa.cost("momentum, dollar volume and 50") == 2 * wa.ITEM_COST
    assert wa.cost("arrow the breakout bar and flag pullbacks to the 21 EMA") == 2 * wa.PART_COST
    # the list inside the bracket is the words of ONE part
    assert wa.cost("grade the trend strength (fast, medium and slow averages)") == wa.PART_COST


def test_CONTROL_an_ask_that_cannot_be_read_is_never_judged_light(monkeypatch):
    def broken(_text):
        raise ValueError("no pieces")
    monkeypatch.setattr(ob, "_whole_pieces", broken)
    assert wa.cost(ROWS) == float(ob.parts_asked(ROWS)) > wa.WHOLE_MAX_COST
    assert not wa.fits(ROWS, 60) and CAPPED in ob.budget_text(ROWS)


def test_the_route_and_the_press_are_untouched():
    """A whole build is still the JavaScript writer's first (`big_ask`), and a part it does leave is still said and offered."""
    assert ob.big_ask(ROWS)
    out = ob.next_parts({"ok": True, "reply": "It grades eight rows."}, {"later": ["dollar volume"]}, lambda r, l: f"{r} {l}", ROWS)
    assert out["reply"].endswith("Not added yet: dollar volume.") and out["next_step"]["label"] == ob.NEXT_PARTS_LABEL
