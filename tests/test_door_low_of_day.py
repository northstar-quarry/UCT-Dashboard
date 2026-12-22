"""THE LOW OF THE DAY IS THE SESSION'S, NEVER ONE BAR'S (2026-12-12, the owner's table, live twice).

"Lets make a table that shows ATR, ATR %, Position sizing for 100K account with LOD stop, ..." was built on a daily chart with
`bar.low` as the stop. Right there; on a 5-minute chart the stop was the last five minutes' low (418.33 where the session's was
414.54) and the risk per share $0.30 instead of $4.09. The rule says it in each lane's own spelling, and the check reads it off the
build. No model calls.
"""
from __future__ import annotations

import datetime as dt
import random

import pytest

from api.services import door_build_rules as rules
from api.services import door_lints, door_self_verify as dsv

OWNER = "Lets make a table that shows ATR, ATR %, Position sizing for 100K account with LOD stop, % of ATR used on current candle"
ONE_BAR = {"js": "compute(bar) { const r = bar.close - bar.low; return { r } }",
           "pine": "risk = close - low\nplot(risk)",
           "formula": {"ops": [{"op": "create", "outputs": [{"key": "r", "tree": {"type": "op", "name": "-", "args": [
               {"type": "series", "name": "close"}, {"type": "series", "name": "low"}]}}]}]}}
SESSION = {"js": "compute(bar) { const s = bar.session; if (s.regular) bar.state.lo = Math.min(bar.state.lo, bar.low) }",
           "pine": "newDay = session.isfirstbar_regular\nd := newDay ? low : math.min(d, low)",
           "formula": {"ops": [{"op": "create", "outputs": [{"key": "r", "tree": {"type": "op", "name": "?:", "args": [
               {"type": "series", "name": "isintraday"}, {"type": "call", "name": "sessionLow", "args": []}, {"type": "series", "name": "low"}]}}]}]}}


def codes(lane, built, words, tf="D"):
    return [x.code for x in door_lints.lints(lane, built, words, tf)]


@pytest.mark.parametrize("lane", ["js", "pine", "formula"])
@pytest.mark.parametrize("words", [OWNER, "position size with a stop at today's low", "mark the high of day", "stop at the low of the day"])
def test_THE_CASE_a_day_low_read_off_one_bar_is_found_in_every_lane(lane, words):
    assert "day-from-one-bar" in codes(lane, ONE_BAR[lane], words)
    assert "day-from-one-bar" not in codes(lane, SESSION[lane], words)


@pytest.mark.parametrize("words", ["draw a line at the gap-day low", "mark a close under yesterday's low", "a new 20-day low", "the prior day's low",
                                   "a ratio of today's range to its 20 day average", "shade the current candle's range",
                                   "a stop at yesterday's low of the day"])
def test_CONTROL_another_days_low_or_a_daily_bars_range_is_not(words):
    assert "day-from-one-bar" not in codes("js", ONE_BAR["js"], words)


def test_the_days_range_counts_on_an_intraday_chart_only():
    said = "show today's range so far in a table"
    assert "day-from-one-bar" in codes("js", ONE_BAR["js"], said, "5") and "day-from-one-bar" not in codes("js", ONE_BAR["js"], said, "D")


def test_the_finding_reaches_the_repair_and_the_member_in_plain_words():
    v = dsv.with_lints(dsv.Verdict(ran=True, facts={"bars": 260, "sym": "AAPL", "tf": "D"}), "js", ONE_BAR["js"], OWNER)
    assert [f.code for f in v.findings] == ["day-from-one-bar"]
    assert "REGULAR SESSION" in dsv.repair_note(v.facts, v.findings, lane="js")
    assert "not the whole day's" in dsv.member_sentence(v.findings[0])


@pytest.mark.parametrize("lane", ["js", "script", "formula"])
def test_every_lane_is_told_in_its_own_words(lane):
    assert rules.day_range_rule(lane) in rules.text(lane) and rules.DAY_RANGE_SPELLING[lane] in rules.text(lane)


def test_the_javascript_spelling_is_the_sessions_low_and_high_on_every_bar():
    """The rule's own lines, run on a week of 5-minute bars with extended hours and on a daily chart."""
    from api.services import script_server_lane as ssl
    said = rules.DAY_RANGE_SPELLING["js"]
    body = said[said.index("`if (s.regular)") + 1:said.index("` with")]
    source = ("indicator({ name: 'x', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], outputs: { lo: { type: 'line', label: "
              "'lo' }, hi: { type: 'line', label: 'hi' } }, compute(bar) { const s = bar.session, st = bar.state; " + body +
              " return { lo: st.lo ?? null, hi: st.hi ?? null } } })")
    rnd, bars, want, close = random.Random(3), [], [], 400.0
    for day in ("2026-12-09", "2026-12-10", "2026-12-11"):
        at, lo, hi = dt.datetime.fromisoformat(day).replace(tzinfo=dsv._ET), *(want[-1] if want else (None, None))
        for m in range(240, 1200, 5):
            o, close = close, close + rnd.uniform(-1, 1)
            h, low = max(o, close) + 0.3, min(o, close) - 0.3
            bars.append({"t": int((at + dt.timedelta(minutes=m)).timestamp()), "o": o, "h": h, "l": low, "c": close, "v": 100})
            if 570 <= m < 960:
                lo, hi = (low, h) if m == 570 else (min(lo, low), max(hi, h))
            want.append((lo, hi))
    try:
        cols = ssl.run(source, bars, **dsv.js_supply(source, "TSLA", "5")(bars))["columns"]
    except ssl.ScriptRefused as refused:
        if refused.guard == ssl.GUARD_RUN:
            raise
        pytest.skip(f"no sandbox here: {refused.guard}")
    assert list(zip(cols["lo"], cols["hi"])) == pytest.approx(want, nan_ok=True) if None not in want[0] else all(
        (a is None and b is None) if w[0] is None else (a == pytest.approx(w[0]) and b == pytest.approx(w[1])) for a, b, w in zip(cols["lo"], cols["hi"], want))
