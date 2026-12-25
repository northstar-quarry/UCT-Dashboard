"""(2026-12-22) WHAT THE WRITER IS TOLD ABOUT THE HELPERS' NEW OPTIONS IS WHAT THE ENGINE DOES.

#6016 gave three helpers of a JavaScript indicator options the writer's table did not name, so no build could use them:
  - `bar.ta.marketCycle`: `signalLow` / `signalLowBar` / `newCount`, and an `exit: 'rallyLow'` signal with two ends that
    re-arms (asked for "on until the rally low is undercut", the writer called the helper and the state never re-armed);
  - `bar.ta.eventStats(event, horizon, { base: 'before' })`: the event bar's own move is in the return;
  - `bar.ta.divergence(osc, { tf })`: the swings of a daily, weekly or monthly timeframe;
Two sentences the writer was told that the engine does not do are corrected with them, each by its own run:
  - a week's or a month's date IS served: `bar.tf('W' | 'M', 'time' | 'day', k)` is the calendar start of the finished period;
  - a `format: 'percent'` output holds 25 for 25% (the chart writes the number it is handed with a % sign).
Each sentence added to `helperTable.json` is run here through the server's lane on bars written for it, beside a control
that shows the sentence can be false. The table's text is pinned in the same test as the run that proves it.
"""
import math
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import ast_interpret
from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl

pytest.importorskip("quickjs")

DOC = js._helper_doc()


def _row(name):
    return next(r for group in ("ta", "bar") for r in DOC[group] if r[0].startswith(name))


def _days(n, start=date(2024, 1, 2)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


# ── marketCycle ─────────────────────────────────────────────────────────────────────────────────────────────────────────
# a rise, a correction, a follow-through day (bar 31, rally low 105.8), a second correction that holds that low with its
# own follow-through day (bar 61, low 125.8), a fall through that low (bar 82), and a third follow-through day (bar 87)
_PATH = [(100, 1), (120, 20), (106, 7), (108, 1), (109, 1), (110, 1), (113, 1), (140, 20), (126, 6), (127, 1), (128, 1),
         (129, 1), (133, 1), (150, 12), (120, 10), (121, 1), (122, 1), (123, 1), (127, 1), (140, 10)]


def _cycle_bars():
    closes, cur = [], 100.0
    for target, steps in _PATH:
        closes += [round(cur + (target - cur) * k / steps, 4) for k in range(1, steps + 1)]
        cur = target
    days, bars = _days(len(closes)), []
    for i, c in enumerate(closes):
        p = closes[i - 1] if i else c
        bars.append({"t": days[i], "o": p, "h": max(p, c) + 0.2, "l": min(p, c) - 0.2, "c": c,
                     "v": 1000 + (i % 7) * 10 + (2000 if i and c / p - 1 > 0.0125 else 0)})
    return bars


_CYCLE = """indicator({ outputs: { on: {}, low: {}, lowBar: {}, ftd: {}, failed: {}, under: {}, up: {} }, compute(bar) {
  const m = bar.ta.marketCycle(%s)
  return { on: m.signalLow !== null ? 1 : 0, low: m.signalLow, lowBar: m.signalLowBar, ftd: m.ftd ? 1 : 0, failed: m.failed ? 1 : 0,
    under: m.newCount ? ['correction', 'rally'].indexOf(m.newCount.state) : null, up: m.state === 'uptrend' || m.state === 'pressure' ? 1 : 0 } } })"""


def _cycle(opts):
    return ssl.run(_CYCLE % opts, _cycle_bars())["columns"]


def test_the_rally_low_exit_has_two_ends_and_re_arms_as_the_table_says():
    row, said = _row("marketCycle("), DOC["gated"]["marketCycle"]["say"]
    # (2026-12-25) worded with the engine's owner: a takeover KEEPS the signal on and moves its low; only the undercut ends it
    assert ("a follow-through day's signal then ends only on a low under signalLow; a later correction's own "
            "follow-through day keeps it on, with signalLow moved to its own low; after an undercut the next "
            "follow-through day turns it on again") in row[2]
    assert ("is m.on: true from a follow-through day until a low under that day's rally low (m.off is true on that bar "
            "only), and on again at the next follow-through day; a later correction that has not undercut it leaves it "
            "on, and that correction's own follow-through day keeps it on and moves the low up to its own "
            "(say so in the reply)") in said
    c = _cycle("{ exit: 'rallyLow' }")
    assert [i for i, v in enumerate(c["ftd"]) if v] == [31, 61, 87]
    # ON from the follow-through day, and not before it (the bars open in an uptrend no follow-through day began)
    assert set(c["on"][:31]) == {0} and c["up"][0] == 1
    assert set(c["on"][31:82]) == {1} and (c["low"][31], c["lowBar"][31]) == (105.8, 27)
    # a later correction that holds the low does not end it; its own follow-through day takes over, on its own higher low
    assert c["low"][60] == 105.8 and (c["low"][61], c["lowBar"][61]) == (125.8, 57)
    # END: the low is undercut
    assert _cycle_bars()[82]["l"] < 125.8 <= min(b["l"] for b in _cycle_bars()[61:82])
    assert c["failed"][82] == 1 and set(c["on"][82:87]) == {0} and c["low"][82] is None
    # RE-ARMS at the next follow-through day
    assert set(c["on"][87:]) == {1} and c["low"][87] == 119.8


def test_CONTROL_without_the_option_a_new_decline_ends_it_with_the_low_untouched():
    c = _cycle("{}")
    assert set(c["on"][31:56]) == {1} and set(c["on"][56:61]) == {0}       # off at bar 56, the 105.8 low never touched
    assert min(b["l"] for b in _cycle_bars()[31:61]) > 105.8
    assert "(the rally low undercut, or a new correction from the uptrend's high)" in DOC["gated"]["marketCycle"]["say"]


def test_the_signals_low_is_given_exactly_while_a_signal_is_on_on_either_exit_and_a_count_runs_under_a_held_one():
    row = _row("marketCycle(")
    assert row[1].endswith("distDay, on, off, signalLow, signalLowBar, newCount}")
    assert "signalLow / signalLowBar: the on signal's low and its bar, else null" in row[2]
    assert "newCount: a later correction's count under it, else null" in row[2]
    for opts in ("{}", "{ exit: 'rallyLow' }"):
        c = _cycle(opts)
        assert all((low is None) == (bar is None) == (on == 0) for low, bar, on in zip(c["low"], c["lowBar"], c["on"])), opts
        assert c["low"][40] == 105.8 and c["low"][10] is None, opts
    held, plain = _cycle("{ exit: 'rallyLow' }"), _cycle("{}")
    assert held["under"][56:61] == [0, 0, 1, 1, 1]                        # the second correction, then its rally attempt
    assert set(held["under"][31:56]) == {None} and held["under"][61] is None
    assert set(plain["under"]) == {None}                                    # CONTROL: no signal is held over a correction


# ── eventStats ──────────────────────────────────────────────────────────────────────────────────────────────────────────
_CLOSES = [100, 101, 102, 110, 111, 112, 113, 114, 115, 100, 101, 102, 103, 104, 105, 106]     # events on bars 3 and 9
_STATS = """indicator({ outputs: { a: {}, b: {}, z: {} }, compute(bar) {
  bar.set('ev', bar.index === 3 || bar.index === 9 ? 1 : 0)
  return { a: bar.ta.eventStats('ev', 2).avgPct, b: bar.ta.eventStats('ev', 2, { base: 'before' }).avgPct,
    z: bar.ta.eventStats('ev', 0, { base: 'before' }).avgPct } } })"""


def test_base_before_measures_from_the_close_before_the_event_so_its_own_move_is_counted():
    row = _row("eventStats(")
    assert row[0] == "eventStats(event, horizon = 5, { base = 'event' })"
    assert ("base: 'before' measures from the close before the event, so the event bar's own move is counted: "
            "use it for earnings") in row[2]
    bars = [{"t": t, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000} for t, c in zip(_days(len(_CLOSES)), _CLOSES)]
    got = ssl.run(_STATS, bars)["columns"]
    before = 50 * ((112 / 102 - 1) + (102 / 115 - 1))           # from bars 2 and 8, the closes before the events
    assert got["b"][-1] == pytest.approx(before)
    assert got["z"][-1] == pytest.approx(50 * ((110 / 102 - 1) + (100 / 115 - 1)))     # horizon 0: the event bars' moves
    # CONTROL: the default leaves the event bar's move out, and the two differ
    assert got["a"][-1] == pytest.approx(50 * ((112 / 110 - 1) + (102 / 100 - 1)))
    assert abs(got["a"][-1] - got["b"][-1]) > 2
    with pytest.raises(ssl.ScriptRefused, match="base is 'event' or 'before'"):
        ssl.run(_STATS.replace("base: 'before' }).avgPct,", "base: 'after' }).avgPct,"), bars)


# ── divergence ──────────────────────────────────────────────────────────────────────────────────────────────────────────
_N = 400
_DIV_DAYS = _days(_N, date(2023, 1, 2))
_DIV_CLOSE = [round(100 - i * 0.04 + 14 * math.sin(i / 17.0) * (1 - i / 900.0) + 2 * math.sin(i / 3.1), 4) for i in range(_N)]
_DIV_BARS = [{"t": _DIV_DAYS[i], "o": _DIV_CLOSE[i - 1] if i else c, "h": max(c, _DIV_CLOSE[i - 1] if i else c) + 0.3,
              "l": min(c, _DIV_CLOSE[i - 1] if i else c) - 0.3, "c": c, "v": 1000 + i} for i, c in enumerate(_DIV_CLOSE)]
_DIV = """indicator({ timeframes: %s, outputs: { bull: {}, from: {}, to: {}, time: {}, at: {} }, compute(bar) {
  bar.set('rsi', %s)
  const d = bar.ta.divergence('rsi', %s), p = d.low
  return { bull: d.bull ? 1 : 0, from: p ? p.from.index : null, to: p ? p.to.index : null,
    time: p && p.to.time !== undefined ? p.to.time : null, at: p && p.to.confirmedIndex !== undefined ? p.to.confirmedIndex : null } } })"""


def _weekly(key):
    """a weekly read of these daily bars, as the lane computes one (the last finished week on each day)"""
    p = ssl.parse_read_key(key)
    if p.get("start"):
        return {"v": ssl.period_starts(p["tf"], p["back"], _DIV_BARS, "D")}
    col = ast_interpret.interpret(ssl.read_tree(p["sym"], p["tf"], p["field"], p["back"]), [dict(b) for b in _DIV_BARS], opts={"tf": "D"})
    return {"v": [v if isinstance(v, (int, float)) and math.isfinite(v) else None for v in col]}


def _div(timeframes, osc, opts):
    reads = {"symbols": [], "timeframes": timeframes, "read": _weekly}
    return ssl.run(_DIV % (str(timeframes), osc, opts), _DIV_BARS, reads=reads)["columns"]


def test_tf_reads_the_swings_off_that_timeframes_finished_periods_with_the_oscillator_set_from_it():
    row = _row("divergence(")
    assert row[0].endswith("maxBars = 60, on = 'price', tf })")
    assert ("tf: 'D', 'W' or 'M' (listed in timeframes) reads the swings off that timeframe's finished periods (left, right, "
            "minBars, maxBars count them), osc set from it: bar.tfTa('D', 'rsi', 'close', 14)") in row[2]
    opts = "left: 2, right: 2, minBars: 3, maxBars: 30"
    got = _div(["W"], "bar.tfTa('W', 'rsi', 'close', 14)", "{ tf: 'W', %s }" % opts)
    hits = [i for i, v in enumerate(got["bull"]) if v]
    assert hits == [205]
    low_week, earlier = date.fromisoformat(_DIV_DAYS[int(got["to"][205])]), date.fromisoformat(_DIV_DAYS[int(got["from"][205])])
    start = datetime.fromtimestamp(got["time"][205] / 1000, timezone.utc).date()
    assert start.weekday() == 0 and 0 <= (low_week - start).days < 5         # the swing is a WEEK: its low is inside it
    # `right: 2` counts WEEKS: known on the first day after two more weeks have finished, never 2 daily bars later
    assert got["at"][205] == 205 and date.fromisoformat(_DIV_DAYS[205]) == start + timedelta(days=21)
    # `minBars: 3, maxBars: 30` count weeks too: these two lows are 20 weeks apart, 100 daily bars, which 30 bars would refuse
    assert 3 <= (start - (earlier - timedelta(days=earlier.weekday()))).days // 7 <= 30 < int(got["to"][205]) - int(got["from"][205])
    # CONTROL: without tf the swings are the chart's own bars, a different answer with no period on its swings
    own = _div(["W"], "bar.ta.rsi('close', 14)", "{ %s }" % opts)
    assert [i for i, v in enumerate(own["bull"]) if v] != hits and set(own["time"]) == {None}
    # a timeframe not listed is refused by name, and so is one whose periods have no date
    with pytest.raises(ssl.ScriptRefused, match="not declared in the indicator's timeframes list"):
        _div([], "1", "{ tf: 'W' }")
    with pytest.raises(ssl.ScriptRefused, match="tf is 'D', 'W' or 'M'"):
        _div(["60"], "1", "{ tf: '60' }")


# ── the start of a finished week or month ──────────────────────────────────────────────────────────────────────────────
# (the bases steer said a week's date "is not served ... stops the script"; the engine serves it)
_WEEK_DAYS = [d for d in _days(61) if d != "2024-01-15"]                 # the week of Monday 01-15 opens on Tuesday
_WEEK_BARS = [{"t": d, "o": 100 + i, "h": 101 + i, "l": 99 + i, "c": 100 + i, "v": 1000} for i, d in enumerate(_WEEK_DAYS)]
_WEEK = """indicator({ timeframes: ['W', 'M'], outputs: { wt: {}, wc: {}, wt1: {}, wc1: {}, mt: {}, mc: {}, wd: {} }, compute(bar) {
  const d = bar.tf('W', 'day', 0)
  return { wt: bar.tf('W', 'time', 0), wc: bar.tf('W', 'close', 0), wt1: bar.tf('W', 'time', 1), wc1: bar.tf('W', 'close', 1),
    mt: bar.tf('M', 'time', 0), mc: bar.tf('M', 'close', 0), wd: d === null ? null : Number(d.replace(/-/g, '')) } } })"""


def _own(key):
    """a weekly or monthly read of `_WEEK_BARS`, as the lane computes one on a daily chart"""
    p = ssl.parse_read_key(key)
    if p.get("start"):
        return {"v": ssl.period_starts(p["tf"], p["back"], _WEEK_BARS, "D")}
    col = ast_interpret.interpret(ssl.read_tree(p["sym"], p["tf"], p["field"], p["back"]), [dict(b) for b in _WEEK_BARS], opts={"tf": "D"})
    return {"v": [v if isinstance(v, (int, float)) and math.isfinite(v) else None for v in col]}


def test_a_week_or_month_time_read_is_the_calendar_start_of_the_finished_period_the_same_read_gives():
    said = DOC["gated"]["bases"]["say"]
    assert ("bar.tf('W', 'time', k) and bar.tf('M', 'time', k) are the start (Monday, or the 1st, in ms) of the finished week or "
            "month bar.tf('W', src, k) reads; 'day' gives that date as text.") in said
    assert "DATE is not served" not in said and "stops the script" not in said
    got = ssl.run(_WEEK, _WEEK_BARS, reads={"symbols": [], "timeframes": ["W", "M"], "read": _own})["columns"]   # it runs

    def day(ms):
        return None if ms is None else datetime.fromtimestamp(ms / 1000, timezone.utc).date()
    closes = {b["t"]: b["c"] for b in _WEEK_BARS}
    seen = 0
    for i, d in enumerate(_WEEK_DAYS):
        monday = date.fromisoformat(d) - timedelta(days=date.fromisoformat(d).weekday())
        start = day(got["wt"][i])
        if start is None:
            assert got["wc"][i] is None and got["wd"][i] is None
            continue
        seen += 1
        # THE NEWEST FINISHED WEEK: the Monday before this bar's own, even when that week's first session was a Tuesday
        assert start == monday - timedelta(days=7) and start.weekday() == 0, d
        week = [x for x in _WEEK_DAYS if start <= date.fromisoformat(x) < monday]
        assert got["wc"][i] == closes[week[-1]], d                          # ...and the close read beside it is THAT week's
        assert got["wd"][i] == int(start.strftime("%Y%m%d")), d             # 'day': the same date, as text
        if got["wt1"][i] is not None:                                       # k = 1: the week before it
            assert day(got["wt1"][i]) == start - timedelta(days=7) and got["wc1"][i] < got["wc"][i], d
        month = day(got["mt"][i])
        if month is not None:                                               # the newest finished month: its 1st
            first = date.fromisoformat(d).replace(day=1)
            assert month.day == 1 and month == (first - timedelta(days=1)).replace(day=1), d
            assert got["mc"][i] == closes[[x for x in _WEEK_DAYS if x < first.isoformat()][-1]], d
    assert seen > 50 and day(got["wt"][9]) == date(2024, 1, 8) and _WEEK_DAYS[9] == "2024-01-16"
    assert day(got["wt"][13]) == date(2024, 1, 15)                         # a Monday with no bar is still that week's start


# ── a percent output ────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_contract_says_a_percent_output_holds_the_percent_number_and_the_run_hands_it_on_unchanged():
    """the chart then writes the number it is handed with a % sign (`jsLaneTradeResultText.test.js`: 25 reads 25.00% and
    0.25 reads 0.25%, on a marker and in the legend), so the fraction is the wrong number to return"""
    line = next(ln for ln in js.contract().splitlines() if "`format: 'percent'` for a percentage" in ln)
    assert line.endswith("With none it shows two decimals. A percent output holds 25 for 25%, never 0.25.")
    src = ("indicator({ outputs: { pct: { type: 'value', format: 'percent' }, frac: { type: 'value', format: 'percent' } }, "
           "compute(bar) { const prev = bar.past('close', 1); return { pct: prev ? bar.pct(bar.close - prev, prev) : null, "
           "frac: prev ? (bar.close - prev) / prev : null } } })")
    bars = [{"t": t, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000} for t, c in zip(_days(3), (100, 125, 100))]
    run = ssl.run(src, bars)
    assert run["meta"]["outputs"]["pct"]["format"] == "percent"
    assert run["columns"]["pct"][1:] == [25, -20] and run["columns"]["frac"][1:] == [0.25, -0.2]     # no scaling either way


# ── who is told ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_new_options_reach_the_writer_with_the_asks_that_want_them_and_no_others():
    told = js.gated_tools_text("keep the follow-through day signal on until the rally low is undercut, then wait for the next one")[0]
    assert "signalLow, signalLowBar, newCount}" in told and "is m.on: true from a follow-through day" in told
    told = js.gated_tools_text("what did the stock do in the 5 days after each earnings report")[0]
    assert "{ base = 'event' })" in told and "use it for earnings" in told
    told = js.gated_tools_text("show when the weekly rsi diverges from price on my daily chart")[0]
    assert "on = 'price', tf })" in told and "bar.tfTa('D', 'rsi', 'close', 14)" in told
    # CONTROL: an ask that names none of the three is told none of it, and the always-on table does not carry it either
    plain = js.gated_tools_text("arrows when the 8 ema crosses the 21 ema and an rsi pane")[0] + js.helper_table()
    for words in ("signalLow", "base: 'before'", "reads the swings off that timeframe's finished periods"):
        assert words not in plain, words
