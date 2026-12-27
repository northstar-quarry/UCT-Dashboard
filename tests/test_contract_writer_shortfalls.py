"""The writer's measured shortfalls on passing builds: one short sentence per cause, held in the text the writer reads.

* the Trend EMA worked example keeps each fill's opacity in a colour setting of its own (it used to cut the line's
  colour and append ``'33'``, so the fill's opacity in the settings did nothing, and builds copied it);
* rule 22 says code never cuts or appends an alpha; rule 33 keeps two marks that mean different things apart;
* rule 6 asks where a number is read and on which bar a mark appears; rule 21 counts a called helper's conditions;
* rule 7 starts a day counted from an event on the session after it; rule 1 keeps a port's maths; rule 11 names
  implied volatility as the source of an expected move;
* an edit's reply names the settings it added, removed or left off; a trailing stop never loosens between restarts.
"""
from __future__ import annotations

import pathlib
import re

from api.services import door_build_rules as rules
from api.services import reply_voice as rv

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONTRACT = (ROOT / "api/data/script_lane_contract.md").read_text(encoding="utf-8")


def _rule(n: int) -> str:
    m = re.search(rf"^{n}\. (.*)$", CONTRACT, re.M)
    assert m, n
    return m.group(1)


def _trend_ema() -> str:
    blocks = [b for b in re.findall(r"```javascript\n([\s\S]*?)```", CONTRACT) if "name: 'Trend EMA'" in b]
    assert len(blocks) == 1
    return blocks[0]


def test_the_trend_ema_example_never_overwrites_a_colour_settings_opacity():
    src = _trend_ema()
    assert ".slice(0, 7) +" not in src and "substring(0, 7)" not in src
    assert "upFill:   { type: 'color', default: '#26a69a33'" in src
    assert "downFill: { type: 'color', default: '#ef535033'" in src
    assert "band: bar.input.showFill ? (up ? bar.input.upFill : bar.input.downFill) : null," in src


def test_no_worked_example_appends_an_alpha_in_code():
    for src in re.findall(r"```javascript\n([\s\S]*?)```", CONTRACT):
        assert not re.search(r"\.(slice|substring)\(0, ?7\)\s*\+", src)


def test_rule_22_keeps_the_alpha_in_the_setting():
    assert "A fill's alpha is in its own colour setting's default: code never cuts or appends one." in _rule(22)


def test_rule_33_keeps_two_marks_apart():
    assert "Two marks meaning different things never share both colour and side." in _rule(33)


def test_rule_6_says_where_a_number_is_read_and_when_a_mark_appears():
    r6 = _rule(6)
    assert "where each number is read (legend, label, table)" in r6
    assert "on which bar a mark appears (its close, the finished day, N bars late)" in r6


def test_rule_21_counts_a_called_helpers_conditions():
    assert "including a called helper's (a distribution day's volume test)" in _rule(21)


def test_rule_7_starts_an_event_count_on_the_session_after():
    assert "A day counted from an event (\"the day after\") starts at the session after its bar." in _rule(7)


def test_rule_1_keeps_a_ports_maths_and_rule_11_names_implied_volatility():
    assert "A port keeps the source's maths (a simple average of true range is not Wilder's `bar.ta.atr`)." in \
        CONTRACT.split("\n2. ", 1)[0].split("\n1. ", 1)[1]
    assert "implied volatility (an expected move's; an ATR standing in is said)" in _rule(11)


def test_the_duplicate_price_pane_colour_list_is_gone():
    """Rule 33 is the one list of price-pane colours: the older bullet named other hexes for the same choice."""
    assert "#fdd835" not in CONTRACT and "drawn green, pink, blue" not in CONTRACT
    assert "yellow (#facc15)" in _rule(33)


def test_an_edit_reply_names_the_settings_it_changed():
    assert "only what changed and its new value, naming any setting the change added, removed or left off" in \
        rv.EDIT_SHORT_RULE


def test_a_trailing_stop_never_loosens_between_restarts():
    assert "Between restarts a TRAILING stop never loosens" in rules.STOP_RESTART_RULE
    assert "RE-SEEDED ON IT" in rules.STOP_RESTART_RULE


def test_a_default_shows_the_asked_output_in_every_lane():
    """(2026-12-24) A sizing build whose equity and risk start at 0 reads 0 shares on first view, and a stop taken from an
    earlier bar's low sits above a falling price: the default rule says a default shows the output working, in every
    lane (the formula lane's builds included), for account size and risk percent only (a position's own entry or shares
    is still the member's to fill, `door_selfcheck_slots.empty_settings`)."""
    said = ("A DEFAULT SHOWS THE ASKED OUTPUT on the newest bar of an ordinary chart: account size and risk percent "
            "start at a sample (100,000 and 1%), never 0; a stop that can sit on the wrong side of price")
    assert said in rules.DEFAULT_FIRST_RULE
    assert "use one always valid (today's low for a long) and say so." in rules.DEFAULT_FIRST_RULE
    for lane in ("script", "js", "formula"):
        assert said in rules.text(lane), lane
    assert said in rules.js_core_text()
    assert not re.search(r"\b(?:entry|shares|position)\b", rules.DEFAULT_FIRST_RULE.split("A DEFAULT SHOWS", 1)[1])


def test_a_timeframe_row_reads_from_the_charts_own_up():
    """(2026-12-27) A multi-timeframe table built on a daily chart declared only 'W' and 'M': the writer read "it must be
    above the chart's own timeframe", so 'D' was never listed and the daily row stayed empty on an intraday chart, which
    reads the last finished day. The chart's own code is legal (`script_server_lane.own_timeframe_read`), and the text
    now says so, beside the door that agrees; a code below the chart is still sent back."""
    from api.services import script_js_conversation as sjs
    text = sjs.contract()
    assert "at or above the chart's own timeframe (its own reads its own bars)" in text
    assert "a row per timeframe lists each from the chart's own up" in text
    assert "it must be above the chart's own timeframe" not in text
    daily = {"sym": "AAPL", "tf": "D"}
    assert sjs.timeframe_problem("indicator({ timeframes: ['D', 'W', 'M'], outputs: {}, compute(bar) {} })", daily) is None
    assert sjs.timeframe_problem("indicator({ timeframes: ['60', 'D', 'W'], outputs: {}, compute(bar) {} })", daily)
