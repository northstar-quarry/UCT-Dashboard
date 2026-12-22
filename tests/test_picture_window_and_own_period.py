"""⭐⭐ (2026-12-22, a read of the saved builds behind the pictures set and three "wrong period" grades) A PICTURE'S COUNT IS
WEIGHED WHERE THE PICTURE IS, AND A VALUE WITH ITS OWN PERIOD IS COMPUTED ON THAT PERIOD'S BARS.

What the captures showed, and what each test here holds (every shape below is this file's own):

  * a repaired answer gave `picture_reads` again without its candle count: the reads were taken whole, the count was
    gone, and no marker count could be compared (`picture_reads.merged`);
  * one marker in a picture and four on the same bars went unsaid because the writer read 155 candles where a read of
    160 would have said it: the picture's own mark sat one bar outside the quarter-shorter stretch (`read_gap`);
  * four zones in a picture, four said, and builds with a like number in other places: a picture turn is asked to say
    which rule places each zone (`ZONES_NOTE`);
  * the contract's sentences on a day-named setup and an N-day average below a day, on a month's close on a weekly chart,
    on numbering a count and on a reading asked for "as a number": each is run here on the engine's own answer.
"""
from __future__ import annotations

import datetime as dt
import re
from pathlib import Path

import pytest

from api.services import door_picture_facts as facts
from api.services import door_self_verify as dsv
from api.services import picture_reads as pr
from api.services import script_server_lane as ssl
from tests.test_door_picture_facts import CHART, CLOSES, MARKS, answer, diffs, kinds, verdict
from tests.test_door_verify_intraday_history import BARS

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = (ROOT / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")


def words(text):
    return len(text.split())


# ----------------------------------------------------------------- A1: a repaired answer's reads, part by part
FIRST = {"symbol": "AAPL", "last_close": 338.65, "bars": 155, "markers": [{"output": "spike", "count": 1}]}
#: a build that marks four times where the picture shows one, and once more just past where the picture begins
FOUR = [35, 96, 117, 118, 150]


def test_THE_FIX_a_repaired_answer_that_drops_the_candle_count_keeps_the_first_ones():
    again = {"disposition": "script", pr.KEY: {"symbol": "AAPL", "last_close": 338.65, "markers": [{"output": "spike", "count": 1}]}}
    assert diffs(again, verdict(recent=FOUR)) == []                     # what happened: no count of candles, no compare
    got = pr.carried(again, FIRST)
    assert got["bars"] == 155 and again[pr.KEY] is got
    assert kinds(diffs(again, verdict(recent=FOUR))) == [("count", "spike")]


def test_CONTROL_what_the_later_answer_says_wins_part_by_part():
    later = {pr.KEY: {"bars": 180, "markers": [{"output": "spike", "count": 2}], "last_close": None}}
    got = pr.carried(later, FIRST)
    assert got == {"symbol": "AAPL", "last_close": 338.65, "bars": 180, "markers": [{"output": "spike", "count": 2}]}
    assert FIRST["bars"] == 155 and FIRST["markers"][0]["count"] == 1   # the first answer's reads are not written on
    own = {pr.KEY: {"symbol": "MSFT", "bars": 90}}
    assert pr.carried(own, None) == {"symbol": "MSFT", "bars": 90}      # no earlier: its own
    bare = {"disposition": "script"}
    assert pr.carried(bare, FIRST) == FIRST and bare[pr.KEY] == FIRST   # the field left out whole: as before
    assert pr.carried({"disposition": "script"}, None) is None and pr.carried("no answer", FIRST) == FIRST


def test_CONTROL_the_facts_a_repaired_answer_gives_stand_as_they_are_and_its_reads_keep_the_count():
    """A fact left out of a repaired answer may be one the writer no longer holds beyond doubt: only the reads, which
    the picture PRINTS, are filled in from the first answer."""
    held = facts.carried(answer({"boxes": 4, "candles_coloured": False}, markers={"spike": 1}, bars=155), None)
    again = {"disposition": "script", facts.KEY: {"candles_coloured": True}, pr.KEY: {"symbol": "AAPL"}}
    now = facts.carried(again, held)
    assert again[facts.KEY] == {"candles_coloured": True} and now[facts.KEY] == again[facts.KEY]
    assert again[pr.KEY]["bars"] == 155 and facts.facts_of(again)["bars"] == 155


# ------------------------------------------------------------------- A2: the count, weighed where the picture is
@pytest.mark.parametrize("picture, fewest, seen, most, way", [
    (1, 2, 4, 5, "more"), (1, 4, 4, 5, "more"), (0, 1, 3, 3, "more"), (2, 3, 6, 6, "more"),
    (1, 1, 4, 5, None),          # every extra mark is past the quarter-shorter stretch: the read may be too long
    (1, 0, 4, 4, None), (1, 2, 3, 6, None), (2, 3, 4, 9, None), (3, 4, 5, 5, None), (1, 1, 1, 1, None),
    (4, 1, 1, 1, "fewer"), (6, 2, 3, 3, "fewer"), (4, 1, 2, 3, None),
])
def test_THE_RULE_more_is_weighed_on_the_read_stretch_and_held_by_the_shorter_one(picture, fewest, seen, most, way):
    assert facts.read_gap(picture, fewest, seen, most) == way


def test_THE_FINDING_the_pictures_own_mark_one_bar_past_the_shorter_stretch():
    """A read of 155 candles: the quarter-shorter stretch is 116 bars, the marks at 117 and 118 back are outside it."""
    ans, v = answer(markers={"spike": 1}, bars=155), verdict(recent=FOUR)
    assert pr.differences(ans, MARKS, v, CHART, CLOSES) == []
    found = diffs(ans, v)
    assert kinds(found) == [("count", "spike")] and (found[0]["picture"], found[0]["build"], found[0]["way"]) == (1, 4, "more")
    assert "marks 4 times" in facts.findings(found)[0].sentence
    assert kinds(diffs(answer(markers={"spike": 1}, bars=160), v)) == [("count", "spike")]      # and at the other read


def test_CONTROL_a_build_that_is_the_pictures_rule_is_never_found():
    one = answer(markers={"spike": 1}, bars=155)
    assert diffs(one, verdict(recent=[117])) == []                     # the picture's one mark, where the picture has it
    assert diffs(one, verdict(recent=[117, 300, 420])) == []           # and its marks on older bars
    # the writer read 200 candles of a picture that shows 150: the rule's three older marks are past the picture's edge
    assert diffs(answer(markers={"spike": 1}, bars=200), verdict(recent=[60, 155, 170, 185])) == []


def test_CONTROL_marks_at_the_far_edge_of_the_read_are_not_counted():
    """155 read: the last 8 bars of the stretch (5%, rounded up) are left off, so three marks there are not "in the
    picture"; the same three a few bars nearer are."""
    assert diffs(answer(markers={"spike": 1}, bars=155), verdict(recent=[35, 96, 148, 150, 152])) == []
    assert kinds(diffs(answer(markers={"spike": 1}, bars=155), verdict(recent=[35, 96, 140, 142, 144]))) == [("count", "spike")]
    assert facts.READ_MARGIN == 0.05


def test_CONTROL_a_count_that_is_near_fewer_or_of_another_chart():
    assert diffs(answer(markers={"spike": 1}, bars=155), verdict(recent=[35, 96, 117])) == []            # three against one
    assert diffs(answer(markers={"spike": 2}, bars=155), verdict(recent=FOUR)) == []                    # four against two
    assert diffs(answer(markers={"spike": 1}, bars=155, symbol="MSFT"), verdict(recent=FOUR)) == []
    six = answer(markers={"spike": 6}, bars=155)            # six in the picture, three in the build: not a rare draw,
    assert pr.differences(six, MARKS, verdict(recent=[35, 96, 117]), CHART, CLOSES) == []       # so only the gap finds it
    assert [(d["way"], d["build"]) for d in diffs(six, verdict(recent=[35, 96, 117]))] == [("fewer", 3)]


# ------------------------------------------------------------------------- A3: which rule places each zone
def test_a_picture_turn_is_asked_which_rule_places_each_zone(monkeypatch):
    from api.services import script_js_conversation as sjs
    from tests.test_g1_picture_turn import PICTURE
    assert facts.ASK_NOTE.endswith(facts.ZONES_NOTE) and words(facts.ZONES_NOTE) < 30
    assert "which rule places each" in facts.ZONES_NOTE and "where the picture has them" in facts.ZONES_NOTE
    text = sjs._messages("Recreate this indicator", CHART, None, picture=PICTURE)[0]["content"][1]["text"]
    assert facts.ZONES_NOTE in text
    assert "marked zones" not in str(sjs._messages("Recreate this indicator", CHART, None)[0]["content"])   # CONTROL: no picture
    monkeypatch.setenv(facts.ENV, "off")
    assert facts.ZONES_NOTE not in sjs._messages("Recreate this indicator", CHART, None, picture=PICTURE)[0]["content"][1]["text"]


# ------------------------------------------------------------------- B: the contract's sentences, on the engine
def rule(n):
    return re.search(rf"^{n}\. .*$", CONTRACT, re.M).group(0)


SAID = {
    27: ["a day-named setup (inside day, tight day), ",
         " An N-day average is `bar.tfTa('D', ...)`; the chart's bars only time a trigger."],
    14: [" On a weekly chart, month closes come from the days (`bar.intrabars('D', 'close')`, dated by `'time'`): "
         "`periodReturn('M')` and `bar.tf('M')` end on weekly bars."],
    9: [" Asked to number a count, mark every bar of it with its number (a marker's `text: '<key>'`)."],
    29: [" A reading asked for \"as a number\" is printed, not plotted: a one-cell `bar.table` or a `bar.label`, "
         "coloured by its rule."],
}


def test_the_sentences_are_in_their_rules_and_short():
    for n, parts in SAID.items():
        for part in parts:
            assert part in rule(n), (n, part)
    assert sum(words(p) for p in SAID[27] + SAID[14]) < 45                      # a value with its own period
    assert all(words(p) < 25 for p in SAID[9] + SAID[29])
    total = sum(words(p) for parts in SAID.values() for p in parts) + words(facts.ZONES_NOTE)
    assert total < 110, total
    assert rule(27).startswith("27. A DAY RULE ON A CHART BELOW A DAY IS JUDGED ON FINISHED DAYS.")
    assert rule(14).startswith("14. A PERIOD'S RETURN")


def _days(last, n=60):
    """`n` sessions ending `last`, each one's close its own month and day (27 November closes at 1127)."""
    out, day = [], last
    while len(out) < n:
        if day.weekday() < 5:
            c = float(day.month * 100 + day.day)
            out.append({"t": day.isoformat(), "o": c, "h": c, "l": c, "c": c, "v": 1})
        day -= dt.timedelta(days=1)
    return out[::-1]


needs_sandbox = pytest.mark.skipif(not ssl.available(), reason="needs the script sandbox")
N_DAY = ("indicator({ name: 'x', pane: 'own', timeframes: ['D'], inputs: {}, "
         "outputs: { daily: { type: 'line', label: '20-day' }, chart: { type: 'line', label: '20-bar' }, "
         "inside: { type: 'line', label: 'Inside day' } }, "
         "compute: function(bar) { var h0 = bar.tf('D', 'high'), h1 = bar.tf('D', 'high', 1); "
         "return { daily: bar.tfTa('D', 'sma', 'close', 20), chart: bar.ta.sma('close', 20), "
         "inside: h0 === null || h1 === null ? null : (h0 < h1 ? 1 : 0) } } })")


@needs_sandbox
def test_RULE_27_an_n_day_average_below_a_day_is_the_days_and_the_charts_bars_give_another_number(monkeypatch):
    days = _days(dt.date(2026, 11, 30))                 # the chart's newest session is the 30th: the 27th is finished
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: days[-cap:] if tf == "D" else BARS[-cap:])
    rows = BARS[-400:]
    cols = ssl.run(N_DAY, rows, **dsv.js_supply(N_DAY, "SPY", "5")(rows))["columns"]
    finished = [d["c"] for d in days[-21:-1]]
    assert cols["daily"][-1] == pytest.approx(sum(finished) / 20)               # 20 finished days, never today's
    five_minute = sum(r["c"] for r in rows[-20:]) / 20
    assert cols["chart"][-1] == pytest.approx(five_minute) and abs(cols["daily"][-1] - five_minute) > 900
    assert cols["inside"][-1] == 0                       # a day's high against the day before's: finished days by `k`


def _weeks(days):
    out = []
    for d in days:
        day = dt.date.fromisoformat(d["t"])
        monday = (day - dt.timedelta(days=day.weekday())).isoformat()
        if not out or out[-1]["t"] != monday:
            out.append({"t": monday, "o": d["c"], "h": d["c"], "l": d["c"], "c": d["c"], "v": 0})
        out[-1].update(c=d["c"], h=max(out[-1]["h"], d["c"]), v=out[-1]["v"] + 1)
    return out


MONTH = ("indicator({ name: 'x', pane: 'own', timeframes: ['D', 'M'], inputs: {}, "
         "outputs: { days: { type: 'line', label: 'Month close' }, read: { type: 'line', label: 'Monthly read' }, "
         "ret: { type: 'line', label: 'Helper' } }, "
         "compute: function(bar) { var st = bar.state, c = bar.intrabars('D', 'close'), t = bar.intrabars('D', 'time'); "
         "for (var i = 0; i < c.length; i++) { var m = new Date(t[i]).getUTCMonth(); "
         "if (st.m !== undefined && m !== st.m) st.done = st.last; st.m = m; st.last = c[i] } "
         "return { days: st.done === undefined ? null : st.done, read: bar.tf('M', 'close'), ret: bar.ta.periodReturn('M') } } })")


@needs_sandbox
def test_RULE_14_on_a_weekly_chart_the_days_give_the_months_close_and_the_monthly_read_ends_on_a_weekly_bar(monkeypatch):
    days = _days(dt.date(2026, 11, 30), n=240)
    weeks = _weeks(days)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: days[-cap:] if tf == "D" else weeks[-cap:])
    cols = ssl.run(MONTH, weeks, **dsv.js_supply(MONTH, "XOM", "W")(weeks))["columns"]
    at = next(i for i, w in enumerate(weeks) if w["t"] == "2026-10-12")          # a week well inside October
    assert weeks[at - 2]["t"] == "2026-09-28" and weeks[at - 2]["c"] == 1002.0  # the week September ends in closes 2 October
    assert cols["days"][at] == 930.0                     # September's last session, read off the days
    assert cols["read"][at] == 1002.0                    # the monthly read on weekly bars: that week's close, 2 October
    # the helper's month ends there too: on the first October week (starting the 5th) it measures from 1002, not 930
    assert cols["ret"][at - 1] == pytest.approx((1009.0 / 1002.0 - 1) * 100)


COUNT = ("indicator({ name: 'x', pane: 'price', inputs: {}, "
         "outputs: { n: { type: 'marker', label: 'Count', position: 'above', text: 'k' }, k: { type: 'value', label: 'k' } }, "
         "compute: function(bar) { var p = bar.past('close', 1), up = p !== null && bar.close > p; "
         "bar.state.k = up ? (bar.state.k || 0) + 1 : 0; "
         "if (bar.isLast) { bar.table('t', null, [[{ text: String(bar.state.k), color: bar.state.k > 3 ? '#ef4444' : '#e5e7eb' }]]); "
         "bar.label('l', bar.index, bar.high, String(bar.state.k), { textColor: '#ef4444', style: 'none' }) } "
         "return { n: bar.state.k > 0, k: bar.state.k } } })")


@needs_sandbox
def test_RULES_9_AND_29_every_bar_of_a_count_carries_its_number_and_a_number_is_printed_in_its_colour():
    closes = [10, 9, 10, 11, 12, 11, 12, 13, 14, 15, 16]
    bars = [{"t": 20260101 + i, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 100} for i, c in enumerate(closes)]
    run = ssl.run(COUNT, bars)
    assert run["columns"]["k"] == [0, 0, 1, 2, 3, 0, 1, 2, 3, 4, 5]
    assert [bool(x) for x in run["columns"]["n"]] == [k > 0 for k in run["columns"]["k"]]      # a mark on EVERY bar of the run
    assert run["meta"]["outputs"]["n"]["text"] == "k"                                        # and its text is the count's value
    texts = {(t["kind"], t["text"], t["color"].lower()) for t in run["drawings"]["texts"]}
    assert texts == {("cell", "5", "#ef4444"), ("label", "5", "#ef4444")}                   # printed, in the rule's colour
    assert run["drawings"]["kinds"] == ["label", "table"] and "line" not in {o["type"] for o in run["meta"]["outputs"].values()}
