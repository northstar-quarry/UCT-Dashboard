"""⭐⭐ (2026-12-22, the second rig drive of ask N044: "let me type in up to 8 trades", 0 of 3 again in both arms)
WITH SETTINGS THAT START EMPTY, "DRAWS NOTHING" IS SAID ONLY OF A SAMPLE THAT WAS REALLY TRIED.

Three things the first sample run (`tests/test_door_waits_on_member.py`) still got wrong, each from a saved build:

* a planner whose first slot starts on the chart's own ticker and the rest on another draws on the member's chart as it
  stands; the check's run named the chart's ticker alone, the engine refused it for the other, and the member read "its
  lines, boxes and tables draw nothing" over a chart that drew them (`FIRST_SLOT_HERE`);
* eight slots that all start on another ticker: the sample typed prices and left that ticker (`ALL_ELSEWHERE`);
* `compute(b)` draws with `b.line(...)`: no drawing call was seen, nothing was said, no sample was run (`NAMED_B`).

The rule after it: what the check could not fill in or supply is NOT TESTED, said so or not said at all. Controls: a
build silent with a full sample keeps its finding; a detector that names its bar `b` and never draws is still told so;
a benchmark is never typed over; a date the bars hold is left alone. The scripts are written for this file."""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import door_selfcheck_slots as slots
from api.services import script_server_lane as ssl
from tests.test_door_waits_on_member import ASK, BARS, CHART, codes

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
NOTHING = "draw nothing"


def planner(ticker: str, shares: str, entry_rule: str, bar: str = "bar", date: str = "'2026-03-10'") -> str:
    """Three trade slots built in a loop. ``ticker`` / ``shares``: slot i's defaults (JavaScript); ``entry_rule``: the
    entry used for a slot whose entry is 0; ``bar``: the name `compute` gives its bar."""
    b = bar
    return ("const inp = {}, ELSE = 'SPY'\n"
            "for (let i = 1; i <= 3; i++) {\n"
            f"  inp['t' + i] = {{ type: 'symbol', default: {ticker}, label: 'Trade ' + i + ' ticker' }}\n"
            "  inp['e' + i] = { type: 'float', default: 0, min: 0, label: 'Trade ' + i + ' entry (0 = close)' }\n"
            "  inp['x' + i] = { type: 'float', default: 0, min: 0, label: 'Trade ' + i + ' stop' }\n"
            f"  inp['d' + i] = {{ type: 'date', default: {date}, label: 'Trade ' + i + ' date' }}\n"
            f"  inp['q' + i] = {{ type: 'int', default: {shares}, min: 0, label: 'Trade ' + i + ' shares' }}\n"
            "}\n"
            "indicator({ name: 'Open trades', pane: 'price', inputs: inp, symbols: [], timeframes: [], data: [],\n"
            "  outputs: { n: { type: 'value', label: 'Trades here', legend: true } },\n"
            f"  compute({b}) {{\n"
            f"    const p = {b}.input, st = {b}.state\n"
            "    let n = 0\n"
            "    for (let i = 1; i <= 3; i++) {\n"
            f"      if (st['a' + i] == null && {b}.session.day >= p['d' + i]) st['a' + i] = {b}.index\n"
            f"      if (!{b}.isLast || st['a' + i] == null) continue\n"
            "      const t = p['t' + i], q = p['q' + i]\n"
            "      if (!t || !(q > 0)) continue\n"
            f"      const c = {b}.symbol(t, 'close')\n"
            f"      if (c === null || Math.abs(c - {b}.close) > 1e-6) continue\n"
            f"      const e = p['e' + i] > 0 ? p['e' + i] : {entry_rule}, x = p['x' + i] > 0 ? p['x' + i] : e * 0.93\n"
            "      if (!(e > 0)) continue\n"
            "      n++\n"
            f"      {b}.line('en' + i, st['a' + i], e, {b}.index + 5, e, {{ color: '#e5e7eb' }})\n"
            f"      {b}.line('st' + i, st['a' + i], x, {b}.index + 5, x, {{ color: '#ef4444' }})\n"
            "    }\n"
            f"    return {{ n: {b}.isLast ? n : null }}\n"
            "  } })")


#: slot 1 starts as 100 shares of the chart's own ticker at the close, the others on SPY: it draws as it stands
FIRST_SLOT_HERE = planner("i === 1 ? 'AAPL' : ELSE", "i === 1 ? 100 : 0", "bar.close")
#: every slot starts on SPY with no entry: nothing until a trade is typed
ALL_ELSEWHERE = planner("ELSE", "0", "0")
#: the same empty planner, its bar named `b`
NAMED_B = planner("''", "0", "0", bar="b")
#: a slot dated after the newest bar never starts on these bars
DATED_AHEAD = planner("''", "0", "0", date="'2031-01-02'")
NEVER_DRAWS = ALL_ELSEWHERE.replace("if (!(e > 0)) continue", "if (e > 0) continue")
#: a detector that names its bar `b`, has nothing to type and never draws
DETECTOR_B = """indicator({ name: 'Ranges', pane: 'price', inputs: { n: { type: 'int', default: 20, min: 2, label: 'Range length' } },
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(b) {
    const hi = b.ta.highest('high', b.input.n)
    if (hi !== null && b.close > hi * 10) b.box('r', b.index - 5, hi, b.index, b.low, {})
    return { v: b.close }
  } })"""
#: the member's own levels, typed as one text: nothing the check knows how to write
TYPED_LIST = """indicator({ name: 'My levels', pane: 'price',
  inputs: { list: { type: 'text', default: '', label: 'Levels (comma separated)' } },
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    const xs = String(bar.input.list).split(',').map(Number).filter((x) => x > 0)
    if (bar.isLast) xs.forEach((x, i) => bar.line('l' + i, bar.index - 20, x, bar.index, x, { color: '#e5e7eb' }))
    return { v: bar.close }
  } })"""


# ------------------------------------------------------------------------------------------------- 1. the false warning

@quickjs
def test_THE_FALSE_WARNING_a_first_slot_on_this_chart_is_seen_drawing_though_the_rest_name_another_ticker():
    v = dsv.verify_js(FIRST_SLOT_HERE, ASK, CHART, bars=BARS)
    assert v.ran and v.findings == [], codes(v.findings)
    assert v.facts["sample_run"]["drew"] == "as-is" and v.facts["sample_run"]["typed"] == {}
    assert v.record["drawings"]["count"] == 2                            # slot 1's entry and stop, as the chart draws them
    assert v.facts["last_values"] == [{"label": "Trades here", "value": 1.0}]
    assert "waits_on" not in v.facts and NOTHING not in (dsv.line_for(v) or "")


def test_every_ticker_the_settings_hold_is_declared_to_the_engine():
    inputs = {"t1": {"type": "symbol", "default": "AAPL", "label": "Trade 1 ticker"},
              "t2": {"type": "symbol", "default": "spy", "label": "Trade 2 ticker"},
              "t3": {"type": "symbol", "default": "", "label": "Trade 3 ticker"}}
    supply = slots.with_chart_symbol({}, inputs, {}, "AAPL", BARS)
    assert supply["reads"]["symbols"] == ["AAPL", "SPY"]
    assert supply["reads"]["read"]("AAPL||close")["v"][-1] == BARS[-1]["c"]
    assert supply["reads"]["read"]("SPY||close")["v"] == [None] * len(BARS)
    assert slots.unsupplied_symbols({}, inputs, {}, "AAPL") == ["SPY"]
    # a ticker the run's own supply already holds keeps its reader and is no gap
    had = {"reads": {"symbols": ["SPY"], "timeframes": [], "read": lambda key: {"v": [7.0] * len(BARS)}}}
    kept = slots.with_chart_symbol(had, inputs, {}, "AAPL", BARS)
    assert kept["reads"]["symbols"] == ["SPY", "AAPL"] and kept["reads"]["read"]("SPY||close")["v"][0] == 7.0
    assert slots.unsupplied_symbols(had, inputs, {}, "AAPL") == []


def test_a_run_that_could_not_be_made_is_not_tested_and_never_draws_nothing():
    drawn = dsv.Finding("drawings-none", "", "its lines draw nothing on any of these bars")
    inputs = {"t1": {"type": "symbol", "default": "", "label": "Trade 1 ticker"},
              "e1": {"type": "float", "default": 0, "label": "Trade 1 entry"}}

    def broke(on):
        raise RuntimeError("the sandbox went away")
    seen: dict = {}
    left, waits = slots.waiting_on_member([drawn], inputs, "AAPL", BARS, broke, seen=seen)
    assert left == [] and waits["untested"] is True and "could not be made" in seen["not_tested"]
    assert slots.waits_line({"waits_on": waits}) is None                 # nothing to name: nothing is said


def test_CONTROL_a_program_that_stops_once_the_sample_is_typed_keeps_its_finding():
    drawn = dsv.Finding("drawings-none", "", "its lines draw nothing on any of these bars")
    inputs = {"t1": {"type": "text", "default": "", "label": "Trade 1 ticker"}}

    def stops(on):
        raise ssl.ScriptRefused(ssl.GUARD_RUN, "bar.symbol('AAPL') is not declared in the indicator's symbols list")
    assert slots.waiting_on_member([drawn], inputs, "AAPL", BARS, stops) == ([drawn], None)


# ---------------------------------------------------------------------------------------- 2. slots on another ticker

@quickjs
def test_slots_that_all_start_on_another_ticker_are_typed_this_charts():
    v = dsv.verify_js(ALL_ELSEWHERE, ASK, CHART, bars=BARS)
    assert v.findings == [], codes(v.findings)
    typed = v.facts["sample_run"]["typed"]
    assert typed["t1"] == "AAPL" and typed["q1"] == 100 and v.facts["sample_run"]["drew"] == "sample"
    lo, hi = min(b["l"] for b in BARS), max(b["h"] for b in BARS)
    assert lo <= typed["x1"] < typed["e1"] <= hi                         # a trade inside the chart's own price range
    assert dsv.line_for(v) == ("UCT's check filled in a sample on AAPL and it drew; on your chart it shows nothing until "
                               "you fill in the ticker, entry, stop and shares in its settings.")
    assert v.record["drawings"]["count"] > 0


def test_which_symbol_settings_are_slots():
    def sym(label, default="SPY"):
        return {"type": "symbol", "default": default, "label": label}
    eight = {f"k{i}": sym(f"{i} Ticker") for i in range(1, 9)}
    assert slots.slot_tickers(eight) == [f"k{i}" for i in range(1, 9)]
    assert slots.sample_inputs(eight, "AAPL", BARS)[0] == {k: "AAPL" for k in eight}
    one = {"t": sym("Ticker"), "e": {"type": "float", "default": 0, "label": "Entry price"}}
    assert slots.slot_tickers(one) == ["t"] and slots.sample_inputs(one, "AAPL", BARS)[0]["t"] == "AAPL"
    # one slot already holds this chart's ticker: the others are the member's other trades and are left
    mixed = {"t1": sym("Trade 1 ticker", "AAPL"), "t2": sym("Trade 2 ticker", "MSFT"),
             "e1": {"type": "float", "default": 0, "label": "Trade 1 entry"}}
    assert set(slots.sample_inputs(mixed, "AAPL", BARS)[0]) == {"e1"}


def test_CONTROL_a_benchmark_or_a_lone_symbol_is_never_typed_over():
    bench = {"b": {"type": "symbol", "default": "SPY", "label": "Benchmark ticker"},
             "c1": {"type": "symbol", "default": "QQQ", "label": "Compare with 1"},
             "c2": {"type": "symbol", "default": "IWM", "label": "Compare with 2"},
             "e": {"type": "float", "default": 0, "label": "Entry price"}}
    assert slots.slot_tickers(bench) == [] and set(slots.sample_inputs(bench, "AAPL", BARS)[0]) == {"e"}
    lone = {"s": {"type": "symbol", "default": "SPY", "label": "Ticker"}, "n": {"type": "int", "default": 20, "label": "Length"}}
    assert slots.slot_tickers(lone) == [] and slots.sample_inputs(lone, "AAPL", BARS) == ({}, [])


@quickjs
def test_a_slot_dated_after_the_newest_bar_is_typed_a_day_the_bars_hold():
    v = dsv.verify_js(DATED_AHEAD, ASK, CHART, bars=BARS)
    assert v.findings == [], codes(v.findings)
    at = BARS[-1 - slots.SAMPLE_BACK]["t"]
    assert v.facts["sample_run"]["typed"]["d1"] == f"{at // 10000}-{at // 100 % 100:02d}-{at % 100:02d}"
    assert "date" in dsv.line_for(v)


def test_CONTROL_a_date_the_bars_hold_is_left_alone_and_a_bar_time_in_seconds_is_read():
    held = {"d": {"type": "date", "default": "2026-03-10", "label": "Trade 1 date"},
            "e": {"type": "float", "default": 0, "label": "Trade 1 entry"},
            "x": {"type": "float", "default": 150, "label": "Trade 1 stop"}}       # a stop the writer chose is kept
    assert set(slots.sample_inputs(held, "AAPL", BARS)[0]) == {"e"}
    ahead = {**held, "d": {"type": "date", "default": "2031-01-02", "label": "Trade 1 date"}}
    in_seconds = [{**b, "t": 1_750_000_000 + i * 86400} for i, b in enumerate(BARS)]
    day = slots.sample_inputs(ahead, "AAPL", in_seconds)[0]["d"]
    assert "2025-06-15" <= day <= "2025-11-30"


def test_the_sample_follows_the_side_and_fills_a_count_and_a_typed_row():
    short = {"side": {"type": "choice", "default": "Short", "options": ["Long", "Short"], "label": "Side"},
             "e": {"type": "float", "default": 0, "label": "Entry"}, "x": {"type": "float", "default": 0, "label": "Stop"},
             "g": {"type": "float", "default": 0, "label": "Target"},
             "n": {"type": "int", "default": 0, "label": "Number of trades"},
             "row": {"type": "text", "default": "", "label": "Trade 1 (ticker, entry, stop, shares)"},
             "note": {"type": "text", "default": "", "label": "Trade 1 note"}}
    sample, _ = slots.sample_inputs(short, "AAPL", BARS)
    assert sample["g"] < sample["e"] < sample["x"] and sample["n"] == 1   # a short's stop is over its entry
    ticker, entry, stop, shares = sample["row"].split(",")
    assert ticker == "AAPL" and float(stop) > float(entry) > 0 and shares == "100" and len(sample["row"]) <= 64
    assert "note" not in sample and slots.unfilled(short, sample) == []   # a note is not the member's data


# ------------------------------------------------------------------------------------------------- 3. never seen

@quickjs
def test_STILL_UNSEEN_a_bar_named_b_is_seen_calling_for_drawings_and_the_sample_is_run():
    assert dsv.js_drawing_families(NAMED_B) == ["line"]
    v = dsv.verify_js(NAMED_B, ASK, CHART, bars=BARS)
    assert v.findings == [] and v.facts["sample_run"]["drew"] == "sample" and v.record["drawings"]["count"] > 0
    assert "filled in a sample on AAPL and it drew" in dsv.line_for(v)


@quickjs
def test_CONTROL_a_detector_that_names_its_bar_b_and_never_draws_is_told_so():
    v = dsv.verify_js(DETECTOR_B, "draw a box over each range", CHART, bars=BARS)
    assert "drawings-none" in codes(v.findings) and "waits_on" not in v.facts
    assert NOTHING in dsv.line_for(v)


def test_the_names_a_program_gives_its_bar():
    assert slots.bar_names("indicator({ compute(bar) { const b = bar.index + 5; bar.line('x', b, 1, b, 2) } })") == ["bar"]
    assert slots.draw_call_rx("indicator({ compute(bar) { bar.line('x', 1, 1, 2, 2) } })") is None
    for head in ("compute(b) {", "compute: function (b) {", "compute: (b) => {", "compute: b => {", "compute(b, extra) {"):
        assert slots.bar_names("indicator({ " + head + " b.box('k', 1, 2, 3, 4) } })") == ["bar", "b"], head
    assert slots.bar_names("indicator({ compute(bar) { const B = bar\n B.table('t', null, []) } })") == ["bar", "B"]
    rx = slots.draw_call_rx("indicator({ compute(b) { b.box('k', 1, 2, 3, 4); grab.line(1); tb.label(2) } })")
    assert [m.group(1) for m in rx.finditer("b.box('k'); grab.line(1); tb.label(2); bar . table (x)")] == ["box", "table"]
    assert slots.bar_names(None) == ["bar"]


# ------------------------------------------------------------------------------------------------- the rule

@quickjs
def test_what_the_check_cannot_type_is_said_as_not_tested():
    v = dsv.verify_js(TYPED_LIST, "let me type my own levels and draw a line at each", CHART, bars=BARS)
    assert v.ran and v.findings == [], codes(v.findings)
    assert v.facts["waits_on"]["untested"] is True and "could not fill in" in v.facts["sample_run"]["not_tested"]
    line = dsv.line_for(v)
    assert line == ("UCT's check did not test what it draws: that waits on the levels you type into its settings, which "
                    "the check could not fill in.")
    assert NOTHING not in line and "not shown on the chart" not in line and dsv.member_safe(line)


def test_a_ticker_with_no_bars_in_hand_is_not_tested():
    drawn = dsv.Finding("drawings-none", "", "its boxes draw nothing on any of these bars")
    inputs = {"n": {"type": "int", "default": 20, "label": "Length"},
              "bench": {"type": "symbol", "default": "QQQ", "label": "Benchmark"}}
    left, waits = slots.waiting_on_member([drawn], inputs, "AAPL", BARS, lambda on: [drawn],
                                          unsupplied=lambda on: slots.unsupplied_symbols({}, inputs, on, "AAPL"))
    assert left == [] and waits == {"untested": True, "settings": [], "symbols": ["QQQ"], "sym": "AAPL"}
    assert slots.waits_line({"waits_on": waits}) == ("UCT's check did not test what it draws: it reads QQQ, which the "
                                                     "check had no bars for.")
    # the same benchmark, supplied: the detector's silence is its own and stands
    had = {"reads": {"symbols": ["QQQ"], "timeframes": [], "read": lambda key: {"v": []}}}
    assert slots.waiting_on_member([drawn], inputs, "AAPL", BARS, lambda on: [drawn],
                                   unsupplied=lambda on: slots.unsupplied_symbols(had, inputs, on, "AAPL")) == ([drawn], None)


@quickjs
def test_CONTROL_silent_with_a_full_sample_on_this_chart_still_draws_nothing():
    v = dsv.verify_js(NEVER_DRAWS, ASK, CHART, bars=BARS)
    assert "drawings-none" in codes(v.findings) and "waits_on" not in v.facts
    assert v.facts["sample_run"]["typed"]["t1"] == "AAPL" and v.facts["sample_run"]["drew"] is None
    assert v.facts["sample_run"]["not_tested"] is None and NOTHING in dsv.line_for(v)
