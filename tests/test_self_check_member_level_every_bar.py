"""⭐⭐ (2026-12-21, rig capability-N041) A MARK ON EVERY BAR THAT IS THE MEMBER'S OWN LEVEL HOLDING ON EVERY BAR IS NOT A
FAULT (`door_self_verify.held_member_level`). "A mark for days that trade over 9 million shares" on a symbol that trades
over 9 million shares every day marks every bar; sending that back as `fires-every-bar` made the model narrow the mark to
the first day of each run (never firing on that symbol). It is advice, said to the member, and never a repair.

Controls: the number the model chose (not the member's), a mark the moved level does not stop (a fault that only looks
like the level), a level the bars are not past on every bar, and a genuine onset build."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "AAPL", "tf": "D"}
ASK = ("Panel under the chart with green bars on days that close up 4% or more on higher volume than yesterday and red "
       "bars on days down 4% or more, plus a separate mark for days that trade over 9 million shares")


def _bars(n=120, vol=lambda i: 5e7 + (i % 7) * 1e6):
    d0 = dt.date(2025, 6, 2)
    out = []
    for i in range(n):
        c = 100 + (i % 11) - 5
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": vol(i)})
    return out


HEAVY = _bars()                                            # every bar over 9 million
MIXED = _bars(vol=lambda i: 2e7 if i % 3 == 0 else 4e6)    # a third of the bars over 9 million


def _build(cond: str, default: float = 9000000) -> str:
    return ("indicator({ name: 'Volume days', pane: 'own',\n"
            f"  inputs: {{ bigVol: {{ type: 'float', default: {default}, min: 0, label: 'Big volume shares' }} }},\n"
            "  outputs: { big: { type: 'marker', label: 'Big volume day', position: 'value', shape: 'diamond' },\n"
            "             v: { type: 'histogram', label: 'Volume', format: 'volume' } },\n"
            "  compute(bar) {\n"
            "    const pv = bar.past('volume', 1)\n"
            f"    const big = {cond}\n"
            "    return { big: big ? 1 : null, v: bar.volume }\n"
            "  } })")


EVERY_DAY = _build("bar.volume > bar.input.bigVol")
REVERSED = _build("bar.input.bigVol < bar.volume")
ONSET = _build("pv !== null && pv <= bar.input.bigVol && bar.volume > bar.input.bigVol")
NOT_THE_LEVEL = _build("bar.volume > bar.input.bigVol || bar.close > 0")


def codes(fs):
    return [f.code for f in fs]


def test_the_members_numbers_are_read_as_written():
    assert dsv.member_numbers("days that trade over 9 million shares") == [9e6]
    assert dsv.member_numbers("over 9M or 9,000,000 or 1.5k") == [9e6, 9e6, 1500.0]
    assert dsv.member_numbers("close up 4% or more") == []           # a percentage is never a level of a bar field


@quickjs
def test_THE_RUN_the_members_level_holding_every_day_is_advice_not_a_repair():
    v = dsv.verify_js(EVERY_DAY, ASK, CHART, bars=HEAVY)
    assert v.ran and "fires-every-bar" not in codes(v.findings), v.findings
    assert dsv.LEVEL_EVERY_BAR in codes(v.advice)
    said = dsv.advice_line(v)
    assert said and "9,000,000 you named" in said and dsv.member_safe(said)


@quickjs
def test_a_comparison_written_the_other_way_round_is_the_same_level():
    v = dsv.verify_js(REVERSED, ASK, CHART, bars=HEAVY)
    assert "fires-every-bar" not in codes(v.findings) and dsv.LEVEL_EVERY_BAR in codes(v.advice)


@quickjs
def test_on_a_follow_up_the_number_lives_in_the_members_earlier_words():
    follow = "make the 4% a setting for each side"
    assert "fires-every-bar" in codes(dsv.verify_js(EVERY_DAY, follow, CHART, bars=HEAVY).findings)
    v = dsv.verify_js(EVERY_DAY, follow, CHART, bars=HEAVY, earlier=[ASK])
    assert "fires-every-bar" not in codes(v.findings) and dsv.LEVEL_EVERY_BAR in codes(v.advice)


@quickjs
def test_CONTROL_a_number_the_member_never_wrote_is_still_repaired():
    v = dsv.verify_js(_build("bar.volume > bar.input.bigVol", default=1000000), "mark the heavy volume days", CHART,
                      bars=HEAVY)
    assert "fires-every-bar" in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)


@quickjs
def test_CONTROL_a_mark_the_moved_level_does_not_stop_is_still_repaired():
    v = dsv.verify_js(NOT_THE_LEVEL, ASK, CHART, bars=HEAVY)
    assert "fires-every-bar" in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)


@quickjs
def test_CONTROL_a_level_the_bars_are_not_past_every_day_changes_nothing():
    v = dsv.verify_js(EVERY_DAY, ASK, CHART, bars=MIXED)
    assert "fires-every-bar" not in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)


@quickjs
def test_CONTROL_a_genuine_onset_build_is_judged_as_before():
    """"when it first crosses": the first day of each run is the ask; on bars that are over the level every day it never
    fires, and that silence is still said (nothing here hides it)."""
    v = dsv.verify_js(ONSET, "mark the day volume first crosses above 9 million shares", CHART, bars=HEAVY)
    assert "never-fires" in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)
    v = dsv.verify_js(ONSET, "mark the day volume first crosses above 9 million shares", CHART, bars=MIXED)
    assert "fires-every-bar" not in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)


def test_the_advice_code_is_one_a_member_may_read():
    assert dsv.LEVEL_EVERY_BAR in dsv.MEMBER_FACTS
