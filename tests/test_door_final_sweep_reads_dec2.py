"""(2026-12-02 final sweep on prod) the Create Indicator door: what a word means, a release, and a unit.

  * T045 "VPCI volume price confirmation indicator 5 20". "VPCI" was read as ANOTHER SYMBOL as well as the library's
    Volume Price Confirmation Indicator, so the formula lane's right build of the checked entry was refused for not
    reading VPCI's bars, and the JavaScript lane, handed only the member's words, wrote a VPCI from recall with a price
    ratio for Dormeier's volume multiplier (VWMA5 / VWMA20 for SMA(volume, 5) / SMA(volume, 20)). Now a word the library
    reads as an indicator is no ticker (`library_words`), and every script lane is told UCT's checked formula, Dormeier's
    published definition, and UCT's trader-term definitions (`script_definitions`).
  * T199 the Sahm rule. The script counted a monthly unemployment release only when the rate CHANGED, so an unchanged
    month (common) was skipped and "the last 3" or "the prior 12" months reached further back than that. The script lane
    is told that a release series is one release per calendar month (week), an unchanged one included
    (`script_release_rule`), and the formula lane's repair reads one release per period (`RELEASE_PERIOD_STARTS`).
  * T218 "net liquidity: fed balance sheet minus TGA minus reverse repo". ECON:USFEDBAL and ECON:USTGA are in millions
    of dollars and ECON:USRRP in dollars, so the line subtracted dollars from millions while the reply said "all in
    millions". A sum or difference of economic reads in different units is refused with the factor, read from the
    economic series registry (`check_unit_scales`, `econ_unit`), never from a table of its own.

Every tree below is written here by hand in the shape the sweep recorded (no prod reply is stored in this repository).
Each rail has its CONTROL. No paid calls.
"""
from __future__ import annotations

import datetime as d

import pytest

from api.services import ast_interpret, definition_concierge
from api.services import definition_conversation as dc
from api.services import script_js_conversation as js
from api.services.econ import registry


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def sym(ticker):
    return {"type": "sym", "value": ticker, "args": [S("close")]}


def create(outputs, placement="pane", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it."):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": []}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


DAILY = {"sym": "AAPL", "tf": "D"}


# ── T045: the library's word is no ticker, and the script lane is told what UCT means by it ─────────────────────

T045 = "VPCI volume price confirmation indicator 5 20"


def test_THE_FINDING_T045s_vpci_is_the_library_indicator_not_another_symbol():
    got = dc.understand_turn(T045, DAILY)
    assert [e["id"] for e in got["named"]] == ["volume_price_confirmation_indicator"]
    assert got["other_sym"] is None and "other_symbols" not in got["notes"]
    assert "VPCI" in dc.library_words(got["terms"])


def test_CONTROL_a_ticker_the_library_does_not_name_is_still_another_symbol():
    got = dc.understand_turn("rsi of close compared with MSFT", DAILY)
    assert got["other_sym"] == "MSFT"


def test_THE_FINDING_the_script_lane_is_told_dormeiers_vpci_as_uct_checked_it():
    said = " ".join(dc.script_definitions(T045, DAILY))
    assert "(sma(volume, {short}) / sma(volume, {long}))" in said
    assert "Buff Pelz Dormeier published it: " in said and "VM = SMA(volume, short) / SMA(volume, long)" in said
    assert "settings short = 5, long = 20" in said
    text = js._request_text(T045, DAILY)
    assert "UCT's definitions of the words in this request" in text and "VM = SMA(volume, short)" in text


def test_THE_FINDING_the_script_lane_is_told_a_trader_terms_definition():
    said = " ".join(dc.script_definitions("ANTs like marketsmith shows", DAILY))
    assert "“ANTs” is read as UCT's definition: " in said and "sum(((close > close[1]) ? 1 : 0), 15)" in said


def test_CONTROL_a_request_that_names_nothing_is_told_nothing_more():
    assert dc.script_definitions("a line at the 20 day high", DAILY) == []
    assert "UCT's definitions of the words" not in js._request_text("a line at the 20 day high", DAILY)


# ── T199: one release per month, an unchanged one included ───────────────────────────────────────────────────

def test_THE_FINDING_T199_the_script_lane_counts_one_release_per_month_unchanged_or_not():
    rule = dc.script_release_rule(["EV-FUR-D0", "SPY"])
    assert rule is not None and rule.startswith("RELEASES (a read whose meaning says each month's figure): ")
    assert "Count each release ONCE: on the bar its value changes" in rule
    assert "when a whole period passed with no change, once for that period" in rule
    assert "Never count a release only where the value changes" in rule and "never count one period twice" in rule
    assert "a month's key is the year and month of bar.session.day" in rule and "a week's key" not in rule
    text = js._request_text("sahm rule recession indicator", DAILY)
    assert "each month's on the session its Employment Situation release came out" in text
    assert "Count each release ONCE" in text


def test_M5_the_newest_release_counts_as_soon_as_it_is_out():
    """(review of 2026-12-02, M5) "k = 0 for the last finished month" left the newest release out until its month
    ended: a Sahm reading up to four weeks stale."""
    rule = dc.script_release_rule(["EV-FUR-D0"])
    assert "the newest counts on the bar it is out, never at its period's end" in rule
    assert "counted BEFORE a release out on the same bar" in rule
    assert "last finished" not in rule


def test_M5_the_look_back_spans_a_whole_period_on_the_chart():
    assert ", 60)[1] > barssince(monthfirst, 60)[1]" in dc.release_event("EV-FUR-D0", "M")["Q"]
    assert dc._release_reach("M", "W") == 15 and dc._release_reach("W", "D") == 15
    assert dc._release_reach("M", "60") == 736             # 23 sessions of up to 16 hourly bars, twice
    # (re-review of 2026-12-02, release limits) computed from the chart's minutes, never clamped short: two months of
    # 15-minute bars with extended hours are 2,944, within the reach cap; past the cap there is no reach (refused)
    assert dc._release_reach("M", "15") == 2944 and dc._release_reach("W", "5") == 1920
    assert dc._release_reach("M", "1") is None and dc._release_reach("M", "15", 960) is None


def test_M6_a_week_is_keyed_by_its_monday_never_by_the_weekday_alone():
    """(review of 2026-12-02, M6) `dayofweek < dayofweek[1]` missed a week whose only session was a Monday after a
    Monday, and a week with no session at all."""
    weekly = dc.script_release_rule(["ECON:USFEDBAL"])
    assert weekly.startswith("RELEASES (a read whose meaning says each week's figure)")
    assert "a week's key is the date of the Monday on or before bar.session.day" in weekly
    assert "never bar.session.weekday alone" in weekly
    assert dc.RELEASE_PERIOD_STARTS == {"M": "monthfirst", "W": "weekfirst"}
    avg = call("sma", sym("ECON:USFEDBAL"), N(4))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "f", "tree": avg}])), DAILY)
    assert got is not None and "Q = weekfirst && barssince(" in got.detail and "dayofweek" not in got.detail
    # two weeks whose only session is a Monday, one after the other (dayofweek < dayofweek[1] saw neither start):
    # each is one week by the clock, and each repeated the figure before
    got = _releases({"init": 7.0, "2026-01-08": 7.1, "2026-01-29": 7.2}, d.date(2025, 12, 1), d.date(2026, 1, 30),
                    "weekfirst", 15, skip={"2026-01-13", "2026-01-14", "2026-01-15", "2026-01-16",
                                           "2026-01-20", "2026-01-21", "2026-01-22", "2026-01-23"})
    #  newest first: 7.2 (Jan 29), the weeks of Jan 19 and Jan 12 repeating 7.1, 7.1 (Jan 8), the week of Dec 29
    assert got[:5] == [7.2, 7.1, 7.1, 7.1, 7.0]


def test_CONTROL_reads_with_no_monthly_or_weekly_release_are_told_no_release_rule():
    assert dc.script_release_rule(["SPY", "EV-FRR-D0"]) is None
    assert dc.script_release_rule([]) is None


def test_THE_FINDING_the_formula_repair_reads_one_release_per_month():
    avg = call("sma", sym("EV-FUR-D0"), N(3))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "u", "tree": avg}])), DAILY)
    assert got is not None and got.gate == "envelope:release-average"
    r = 'sym("EV-FUR-D0", close)'
    assert f"C = {r} != {r}[1] (the bar a release is out)" in got.detail
    assert f"Q = monthfirst && barssince({r} != {r}[1], 60)[1] > barssince(monthfirst, 60)[1]" in got.detail
    assert f"E = C || Q || (Q[1] && C[1]) and V = Q && C ? {r}[1] : {r}" in got.detail
    assert "valuewhenOccurrence(E, V, 0)" in got.detail and "taken on the bar it is out" in got.detail
    assert "whose release repeated the figure before" in got.detail
    assert "last finished" not in got.detail and "month != month[1]" not in got.detail


# ── M5: the repair's formula, evaluated ──────────────────────────────────────────────────────────────────────

def _release_trees(r, period, reach):
    off = lambda x, k: {"type": "offset", "value": k, "args": [x]}  # noqa: E731
    c = op("!=", r, off(r, 1))
    q = op("&&", S(period), op(">", off(call("barssince", c, N(reach)), 1), off(call("barssince", S(period), N(reach)), 1)))
    e = op("||", op("||", c, q), op("&&", off(q, 1), off(c, 1)))
    return c, q, e, op("?:", op("&&", q, c), off(r, 1), r)


def _releases(values, start, end, period="monthfirst", reach=60, skip=()):
    """The releases the repair counts, newest first, on daily bars whose close is the release series."""
    bars, v, day = [], values["init"], start
    while day <= end:
        if day.weekday() < 5 and day.isoformat() not in skip:
            v = values.get(day.isoformat(), v)
            bars.append({"t": day.isoformat(), "o": v, "h": v, "l": v, "c": v, "v": 1})
        day += d.timedelta(days=1)
    _c, _q, e, val = _release_trees(S("close"), period, reach)
    return [ast_interpret.interpret(call("valuewhenOccurrence", e, val, N(k)), bars, {}, None, None, {"tf": "D"})[-1]
            for k in range(6)]


def test_M5_the_repair_is_the_formula_it_says():
    spy = {"type": "sym", "value": "SPY", "args": [S("close")]}
    c, q, _e, _v = _release_trees(spy, "monthfirst", 60)
    said = dc.release_event("SPY", "M")
    def bare(text):
        return text.replace("'", '"').replace("(", "").replace(")", "")
    assert bare(definition_concierge.formula_for(c)) == bare(said["C"])
    assert bare(definition_concierge.formula_for(q)) == bare(said["Q"])


def test_M5_each_release_counted_once_the_newest_as_soon_as_it_is_out():
    """(review of 2026-12-02, M5) March repeated February's figure; June's release is out on June 5 and counts from
    that bar, never at the month's end."""
    got = _releases({"init": 4.5, "2026-01-09": 4.4, "2026-02-06": 4.3, "2026-04-03": 4.2, "2026-05-08": 4.5,
                     "2026-06-05": 4.6}, d.date(2025, 11, 3), d.date(2026, 6, 12))
    assert got == [4.6, 4.5, 4.2, 4.3, 4.3, 4.4]


def test_M5_a_repeat_and_a_release_on_one_bar_are_both_counted():
    """April repeated March's figure and May's release was out on May 1, the month's first bar: both count."""
    got = _releases({"init": 4.5, "2026-01-09": 4.4, "2026-02-06": 4.3, "2026-03-06": 4.2, "2026-05-01": 4.0,
                     "2026-06-05": 4.1}, d.date(2025, 11, 3), d.date(2026, 6, 30))
    assert got == [4.1, 4.0, 4.2, 4.2, 4.3, 4.4]


def test_M5_two_releases_in_one_month_are_two():
    got = _releases({"init": 4.5, "2025-12-05": 4.4, "2026-01-02": 4.3, "2026-01-30": 4.2, "2026-02-06": 4.1},
                    d.date(2025, 11, 3), d.date(2026, 2, 27))
    assert got[:4] == [4.1, 4.2, 4.3, 4.4]


def test_CONTROL_a_release_with_no_calendar_period_keeps_the_change_reading():
    quarterly = next(t for t, (code, word) in dc._release_cadences().items() if code is None)
    avg = call("sma", sym(quarterly), N(4))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "q", "tree": avg}])), DAILY)
    assert got is not None and f'valuewhenOccurrence(sym("{quarterly}", close) != sym("{quarterly}", close)[1]' in got.detail


# ── T218: economic reads in one unit ─────────────────────────────────────────────────────────────────────────

NET = op("-", op("-", sym("ECON:USFEDBAL"), sym("ECON:USTGA")), sym("ECON:USRRP"))


def test_THE_UNITS_are_the_registrys():
    assert dc.econ_unit("ECON:USFEDBAL") == ("usd", 1_000_000.0, "Millions USD")
    assert dc.econ_unit("ECON:USRRP") == ("usd", 1.0, "USD")
    assert dc.econ_unit("SPY") is None and dc.econ_unit("ECON:NOT_A_SERIES") is None
    # derived, never restated: the registry's own scale is the one read
    assert dc.econ_unit("ECON:USTGA")[1] == float(registry.get("USTGA")["units"]["scale"])


def test_THE_FINDING_T218s_net_liquidity_subtracts_dollars_from_millions_and_is_refused():
    got = refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": NET}])))
    assert got is not None and got.gate == "envelope:unit-scale"
    assert "ECON:USFEDBAL is in Millions USD and ECON:USRRP in USD" in got.detail and 'sym("ECON:USRRP", close) / 1000000' in got.detail
    assert "say in `reply` which unit the line is in" in got.detail


def test_CONTROL_the_same_line_in_one_unit_passes():
    one = op("-", op("-", sym("ECON:USFEDBAL"), sym("ECON:USTGA")), op("/", sym("ECON:USRRP"), N(1_000_000)))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": one}]))) is None
    scaled = op("-", op("*", sym("ECON:USFEDBAL"), N(1_000_000)), sym("ECON:USRRP"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": scaled}]))) is None
    same = op("-", sym("ECON:USFEDBAL"), sym("ECON:USTGA"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": same}]))) is None


@pytest.mark.parametrize("name, tree", [
    ("retail above 1.1 x retail ex autos", op(">", sym("ECON:USRETAIL"), op("*", N(1.1), sym("ECON:USRETAILXA")))),
    ("M2 less twice M1", op("-", sym("ECON:USM2"), op("*", N(2), sym("ECON:USM1")))),
    ("the average of M2 and M1", op("/", op("+", sym("ECON:USM2"), sym("ECON:USM1")), N(2))),
    ("M1 above half of M2", op(">", sym("ECON:USM1"), op("/", sym("ECON:USM2"), N(2)))),
])
def test_M4_a_coefficient_is_the_members_maths_not_a_unit(name, tree):
    """(review of 2026-12-02, M4) 1.1 and 2 were read as unit conversions, and the repair asked for a unit the reads
    were already in."""
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "x", "tree": tree}]))) is None


def test_M4_CONTROL_a_conversion_short_of_the_registrys_scale_is_still_refused():
    part = op("-", sym("ECON:USFEDBAL"), op("*", sym("ECON:USRRP"), N(1000)))
    got = refused_by(dc.check_unit_scales, patch(create([{"key": "x", "tree": part}])))
    assert got is not None and got.gate == "envelope:unit-scale"


def test_CONTROL_reads_in_different_base_units_are_not_this_rule():
    # a ratio, or jobs beside dollars, is the member's own choice: only one base unit at two scales is held
    ratio = op("/", sym("ECON:USFEDBAL"), sym("ECON:USRRP"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "r", "tree": ratio}]))) is None
    assert dc.econ_unit("ECON:USNFP")[:2] == ("jobs", 1000.0)          # thousands of jobs: another unit, another scale
    mixed = op("-", sym("ECON:USFEDBAL"), sym("ECON:USNFP"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "m", "tree": mixed}]))) is None


# ── M7: the script lane is not told to build the standard stop in place of the member's ──────────────────────

T242 = "atr trailing stop that only starts after a 20 day breakout and resets each new breakout"


def test_M7_a_member_who_asked_for_their_own_stop_is_not_told_the_standard_one_exactly():
    said = " ".join(dc.script_definitions(T242, DAILY))
    assert "the member asked for their OWN stop, one that starts or restarts on 'a 20 day breakout'" in said
    assert "ATR Trailing Stop is UCT's checked formula" not in said
    text = js._request_text(T242, DAILY)
    assert "ATR Trailing Stop is UCT's checked formula" not in text
    assert "with the member's own numbers and rules where they give them" in text


def test_M7_CONTROL_the_standard_stop_is_told_as_checked():
    assert "ATR Trailing Stop is UCT's checked formula" in " ".join(dc.script_definitions("3 atr trailing stop", DAILY))


def test_AT_THE_SHAPES_the_unit_rule_runs_with_the_others():
    got = refused_by(dc.check_formula_shapes, patch(create([{"key": "nl", "tree": NET}])), "net liquidity", DAILY)
    assert got is not None and got.gate == "envelope:unit-scale"


# ── re-review of 2026-12-02 on #3703 ─────────────────────────────────────────

FIVE = {"sym": "AAPL", "tf": "5"}
FIFTEEN = {"sym": "AAPL", "tf": "15"}


def test_RELEASE_LIMIT_a_chart_too_fast_to_hold_a_month_is_refused_with_the_chart_that_does():
    avg = call("sma", sym("EV-FUR-D0"), N(3))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "u", "tree": avg}])), FIVE)
    assert got is not None and got.gate == "envelope:release-average"
    assert "about 8832 bars of 5 minutes" in got.detail and "past the 4600 bars a formula can look back" in got.detail
    assert "a chart of 10 minutes or slower, or a daily chart" in got.detail and "barssince(" not in got.detail


def test_RELEASE_LIMIT_CONTROL_a_15_minute_chart_counts_a_whole_month():
    avg = call("sma", sym("EV-FUR-D0"), N(3))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "u", "tree": avg}])), FIFTEEN)
    assert got is not None and "barssince(monthfirst, 2944)[1]" in got.detail and "past the" not in got.detail


def test_RELEASE_LIMIT_a_month_with_no_release_is_said_to_count_as_a_repeat():
    avg = call("sma", sym("EV-FUR-D0"), N(3))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "u", "tree": avg}])), DAILY)
    assert "a month in which no release came out at all cannot be told from one whose release repeated" in got.detail
    assert "and that a month with no release at all is counted as a repeat of the one before." in got.detail
    assert "cannot be told from one that repeated the figure before" in dc.script_release_rule(["EV-FUR-D0"])


def test_N9_a_converted_term_is_named_in_the_unit_it_is_in_after_the_conversion():
    tree = op("-", sym("ECON:USM2"), op("*", sym("ECON:USM1"), N(1000)))
    got = refused_by(dc.check_unit_scales, patch(create([{"key": "m", "tree": tree}])))
    assert got is not None and got.gate == "envelope:unit-scale"
    assert ("ECON:USM2 is in Billions USD and ECON:USM1 * 1000 in millions of USD (ECON:USM1 itself is in Billions "
            "USD), so the formula puts 1000 of one unit against one of the other") in got.detail
    assert "(ECON:USM1 * 1000) / 1000 is ECON:USM1 * 1000 in Billions USD" in got.detail


def test_N9_the_factor_is_the_one_left_after_the_formulas_own_conversion():
    part = op("-", sym("ECON:USFEDBAL"), op("*", sym("ECON:USRRP"), N(1000)))
    got = refused_by(dc.check_unit_scales, patch(create([{"key": "x", "tree": part}])))
    assert "ECON:USRRP * 1000 in thousandths of USD (ECON:USRRP itself is in USD)" in got.detail
    assert "puts 1000000000 of one unit against one of the other" in got.detail


@pytest.mark.parametrize("message, name", [
    ("chandelier exit that only starts after a 20 day breakout and resets each new breakout", "Chandelier Exit"),
    ("chande kroll stop that starts on each new breakout", "Chande Kroll Stop"),
    ("safezone stop that resets at each new breakout", "Elder SafeZone Stop"),
])
def test_M7_every_named_stop_asked_for_as_the_members_own_is_not_told_as_the_standard(message, name):
    """(re-review of 2026-12-02, M7) the stop-name rule was written with literal BACKSPACE bytes where `\\b` was
    meant, so it matched no name: only the ATR stop (matched by id) was ever told as the member's own."""
    said = " ".join(dc.script_definitions(message, DAILY))
    assert f"{name}: the member asked for their OWN stop" in said and f"{name} is UCT's checked formula" not in said


def test_M7_a_volatility_stop_variant_is_told_no_standard_formula():
    said = " ".join(dc.script_definitions("volatility stop that restarts at each new 20 day high", DAILY))
    assert "is UCT's checked formula" not in said


def test_M7_CONTROL_a_plain_named_stop_is_told_as_checked():
    assert "Chandelier Exit is UCT's checked formula" in " ".join(dc.script_definitions("chandelier exit", DAILY))
