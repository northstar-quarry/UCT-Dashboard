"""⭐⭐ (2026-12-21, rig P5784, ask N044) A BUILD THAT WAITS ON WHAT THE MEMBER TYPES IS CHECKED WITH A SAMPLE TYPED IN,
never told it "draws nothing" for its empty slots (`door_selfcheck_slots.waiting_on_member`). The planner asked for
("let me type in up to 8 trades") drew nothing on its defaults in 3 of 3 builds of both arms, and each reply ended with a
warning that contradicted its own "enter each trade in the settings". The scripts below are written for this file.

Controls: a build that draws nothing even with a sample typed in keeps its finding; a detector with no empty setting is
never run again; a ticker kept in a text setting is not a read the chart supplies."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import door_self_verify as dsv
from api.services import door_selfcheck_slots as slots
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import _turn, model  # noqa: F401 -- fixture by name

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "AAPL", "tf": "D"}
ASK = "let me type in up to 2 trades (ticker, entry, stop, shares) and draw the entry and stop of the one I have open"


def _bars(n=160):
    out, d = [], dt.date(2026, 3, 2)
    for i in range(n):
        c = 180 + 12 * math.sin(i / 11.0) + i * 0.1
        day = d + dt.timedelta(days=i)
        out.append({"t": day.year * 10000 + day.month * 100 + day.day, "o": c - 0.4, "h": c + 1.5, "l": c - 1.5, "c": c,
                    "v": 3e7 + i * 1e4})
    return out


BARS = _bars()
REAL_CHECK = dsv.verify_js


def planner(ticker_setting: str, open_test: str, draws: str = "true") -> str:
    """Two trade slots. ``ticker_setting``: slot i's ticker declaration; ``open_test``: is ticker ``t`` this chart?"""
    return ("const inp = {}\n"
            "for (let i = 1; i <= 2; i++) {\n"
            f"  inp['t' + i] = {ticker_setting}\n"
            "  inp['e' + i] = { type: 'float', default: 0, min: 0, label: 'Trade ' + i + ' entry' }\n"
            "  inp['x' + i] = { type: 'float', default: 0, min: 0, label: 'Trade ' + i + ' stop' }\n"
            "  inp['q' + i] = { type: 'int', default: 0, min: 0, label: 'Trade ' + i + ' shares' }\n"
            "}\n"
            "indicator({ name: 'Open trades', pane: 'price', inputs: inp, symbols: [], timeframes: [], data: [],\n"
            "  outputs: { risk: { type: 'value', label: 'Open risk', legend: true } },\n"
            "  compute(bar) {\n"
            "    let risk = null\n"
            "    for (let i = 1; i <= 2; i++) {\n"
            "      const t = bar.input['t' + i], e = bar.input['e' + i], x = bar.input['x' + i], q = bar.input['q' + i]\n"
            "      if (!t || !(e > 0) || !(x > 0) || !(q > 0)) continue\n"
            f"      if (!({open_test})) continue\n"
            "      risk = (risk ?? 0) + Math.abs(e - x) * q\n"
            f"      if (bar.isLast && {draws}) {{\n"
            "        bar.line('en' + i, bar.index - 20, e, bar.index + 5, e, { color: '#e5e7eb' })\n"
            "        bar.line('st' + i, bar.index - 20, x, bar.index + 5, x, { color: '#ef4444' })\n"
            "      }\n"
            "    }\n"
            "    return { risk }\n"
            "  } })")


EMPTY_SYMBOL = "{ type: 'symbol', default: '', label: 'Trade ' + i + ' ticker' }"
THIS_CHART = "(() => { const c = bar.symbol(t, 'close'); return c !== null && Math.abs(c - bar.close) < 1e-6 })()"
TYPED = planner(EMPTY_SYMBOL, "true")                                  # any filled slot draws
MATCHED = planner(EMPTY_SYMBOL, THIS_CHART)                            # only the slot whose ticker is this chart's
STARTS_HERE = planner("{ type: 'symbol', default: 'AAPL', label: 'Trade ' + i + ' ticker' }", THIS_CHART).replace(
    "default: 0, min: 0, label: 'Trade ' + i + ' entry'", "default: 150, min: 0, label: 'Trade ' + i + ' entry'").replace(
    "default: 0, min: 0, label: 'Trade ' + i + ' stop'", "default: 140, min: 0, label: 'Trade ' + i + ' stop'").replace(
    "default: 0, min: 0, label: 'Trade ' + i + ' shares'", "default: 50, min: 0, label: 'Trade ' + i + ' shares'")
IN_TEXT = planner("{ type: 'text', default: '', label: 'Trade ' + i + ' ticker' }", THIS_CHART)
NEVER_DRAWS = planner(EMPTY_SYMBOL, "true", draws="bar.close < 0")
DETECTOR = """indicator({ name: 'Ranges', pane: 'price', inputs: { n: { type: 'int', default: 20, min: 2, label: 'Range length' } },
  outputs: { v: { type: 'value', label: 'Width' } },
  compute(bar) {
    const hi = bar.ta.highest('high', bar.input.n)
    if (hi !== null && bar.close > hi * 10) bar.box('r', bar.index - 5, hi, bar.index, bar.low, {})
    return { v: null }
  } })"""


def codes(fs):
    return [f.code for f in fs]


# ---------------------------------------------------------------------------------------------------------- the run

@quickjs
def test_THE_RUN_empty_slots_are_no_finding_once_a_sample_draws():
    v = dsv.verify_js(TYPED, ASK, CHART, bars=BARS)
    assert v.ran and v.findings == [], codes(v.findings)
    assert v.facts["waits_on"]["sym"] == "AAPL" and v.facts["waits_on"]["typed"] is True
    line = dsv.line_for(v)
    assert line == ("UCT's check filled in a sample on AAPL and it drew; on your chart it shows nothing until you fill in "
                    "the ticker, entry, stop and shares in its settings.")
    assert "draw nothing" not in line and "not shown on the chart" not in line and dsv.member_safe(line)
    assert v.record["drawings"]["count"] > 0                             # the record is of the run that drew


@quickjs
def test_a_ticker_typed_into_a_symbol_setting_is_read_as_the_chart_reads_it():
    v = dsv.verify_js(MATCHED, ASK, CHART, bars=BARS)
    assert v.findings == [] and "filled in a sample on AAPL" in dsv.line_for(v)


@quickjs
def test_a_build_that_starts_on_this_charts_ticker_is_run_as_it_stands_and_nothing_is_said():
    """The chart supplies a symbol setting's own default as a read, so this build draws there as it is: no finding, and
    no line telling the member to fill in what is already filled."""
    v = dsv.verify_js(STARTS_HERE, ASK, CHART, bars=BARS)
    assert v.ran and v.findings == [] and "waits_on" not in v.facts
    assert "sample" not in (dsv.line_for(v) or "")


@quickjs
def test_CONTROL_a_ticker_kept_in_a_text_setting_is_not_a_read_the_chart_supplies():
    v = dsv.verify_js(IN_TEXT, ASK, CHART, bars=BARS)
    assert "drawings-none" in codes(v.findings) and "waits_on" not in v.facts


@quickjs
def test_CONTROL_a_build_silent_even_with_the_sample_keeps_its_finding():
    v = dsv.verify_js(NEVER_DRAWS, ASK, CHART, bars=BARS)
    assert "drawings-none" in codes(v.findings)
    line = dsv.line_for(v)
    assert "draw nothing on any of these bars" in line and "sample" not in line


# ---------------------------------------------------------------------------------------------------------- the sample

INPUTS = {"t1": {"type": "symbol", "default": "", "label": "Trade 1 ticker"},
          "e1": {"type": "float", "default": 0, "label": "Trade 1 entry"},
          "x1": {"type": "float", "default": 0, "label": "Trade 1 stop"},
          "g1": {"type": "float", "default": 0, "label": "Trade 1 target"},
          "q1": {"type": "int", "default": 0, "label": "Trade 1 shares"},
          "d1": {"type": "date", "default": "", "label": "Trade 1 date"},
          "on1": {"type": "bool", "default": False, "label": "Trade 1 on"},
          "side1": {"type": "choice", "default": "Long", "label": "Trade 1 side"},
          "len": {"type": "int", "default": 0, "label": "Offset (bars)"},
          "col": {"type": "color", "default": "#ef4444", "label": "Stop colour"},
          "bench": {"type": "symbol", "default": "SPY", "label": "Benchmark"}}


def test_the_sample_is_a_trade_a_member_could_have_typed_on_this_chart():
    sample, labels = slots.sample_inputs(INPUTS, "AAPL", BARS)
    at = BARS[-1 - slots.SAMPLE_BACK]
    assert sample["t1"] == "AAPL" and sample["e1"] == round(at["c"], 2)
    assert sample["x1"] < sample["e1"] < sample["g1"] and sample["q1"] == 100 and sample["on1"] is True
    assert sample["d1"] == f"{at['t'] // 10000}-{at['t'] // 100 % 100:02d}-{at['t'] % 100:02d}"
    assert set(sample) == {"t1", "e1", "x1", "g1", "q1", "d1", "on1"}     # nothing the member would not type is touched
    assert labels == ["Trade 1 ticker", "Trade 1 entry", "Trade 1 stop", "Trade 1 target", "Trade 1 shares", "Trade 1 date"]


def test_the_charts_own_symbol_is_supplied_only_for_a_symbol_setting_that_holds_it():
    sample, _ = slots.sample_inputs(INPUTS, "AAPL", BARS)
    supply = slots.with_chart_symbol({"data_columns": {"x": [1]}}, INPUTS, sample, "AAPL", BARS)
    # (2026-12-22) every ticker the settings hold is declared, or the engine refuses the run: the benchmark too
    assert supply["data_columns"] == {"x": [1]} and supply["reads"]["symbols"] == ["AAPL", "SPY"]
    assert supply["reads"]["read"]("SPY||close")["v"] == [None] * len(BARS)       # ...with no value: it was not in hand
    assert supply["reads"]["read"]("AAPL||close")["v"] == [b["c"] for b in BARS]
    assert supply["reads"]["read"]("AAPL||high|2")["v"][:3] == [None, None, BARS[0]["h"]]
    as_text = {**INPUTS, "t1": {"type": "text", "default": "", "label": "Trade 1 ticker"}}
    typed, _ = slots.sample_inputs(as_text, "AAPL", BARS)
    assert typed["t1"] == "AAPL" and slots.with_chart_symbol({}, as_text, typed, "AAPL", BARS) == {}
    assert slots.with_chart_symbol({}, INPUTS, sample, "MSFT", BARS) == {}        # the sample names another chart


def test_CONTROL_nothing_to_type_is_no_sample():
    plain = {k: INPUTS[k] for k in ("side1", "len", "col", "bench")}
    assert slots.sample_inputs(plain, "AAPL", BARS) == ({}, [])
    assert slots.sample_inputs(INPUTS, "AAPL", []) == ({}, []) and slots.sample_inputs(None, "AAPL", BARS) == ({}, [])


def test_CONTROL_no_silence_or_nothing_empty_means_no_second_run():
    runs = []

    def counted(inputs):                                                 # (a raise here would be swallowed: count instead)
        runs.append(inputs)
        return []
    silent = [dsv.Finding("drawings-none", "", "its lines draw nothing on any of these bars")]
    loud = [dsv.Finding("fires-every-bar", "k", "fires on nearly every bar")]
    plain = {k: INPUTS[k] for k in ("side1", "len", "col", "bench")}
    assert slots.waiting_on_member(silent, plain, "AAPL", BARS, counted) == (silent, None)    # the detector's case
    assert slots.waiting_on_member(loud, INPUTS, "AAPL", BARS, counted) == (loud, None)
    held = [dsv.Finding("never-fires", "k", "never fired", sessions=9)]
    assert slots.waiting_on_member(held, INPUTS, "AAPL", BARS, counted) == (held, None)
    assert runs == []
    assert slots.waiting_on_member(silent, INPUTS, "AAPL", BARS, counted)[0] == [] and len(runs) == 1   # it can count


def test_only_the_silence_the_sample_ends_is_dropped():
    drawn = dsv.Finding("drawings-none", "", "its lines draw nothing on any of these bars")
    line = dsv.Finding("plots-empty", "risk", "`Open risk` has no value on any bar")
    other = dsv.Finding("hardcoded-length", "", "a length is fixed")
    left, waits = slots.waiting_on_member([drawn, line, other], INPUTS, "AAPL", BARS, lambda on: [line])
    assert left == [line, other] and waits["settings"][0] == "Trade 1 ticker"
    same, none = slots.waiting_on_member([drawn, line], INPUTS, "AAPL", BARS, lambda on: [drawn, line])
    assert same == [drawn, line] and none is None
    # (2026-12-22) the run could not be made: not tested, never "draws nothing" (`tests/test_door_sample_second_drive.py`)
    failed, untested = slots.waiting_on_member([drawn, other], INPUTS, "AAPL", BARS, lambda on: None)
    assert failed == [other] and untested["untested"] is True


def test_the_line_names_what_to_fill_in_without_the_slot_numbers():
    said = slots.waits_line({"waits_on": {"settings": ["Trade 1 ticker", "Trade 1 entry", "Trade 2 ticker", "Trade 2 entry"],
                                          "sym": "MSFT", "typed": True}})
    assert said == ("UCT's check filled in a sample on MSFT and it drew; on your chart it shows nothing until you fill in "
                    "the ticker and entry in its settings.")
    switched = slots.waits_line({"waits_on": {"settings": ["Trade 1 on", "Trade 2 on"], "sym": "MSFT", "typed": False}})
    assert switched.startswith("UCT's check turned on the setting \"Trade 1 on\" on MSFT and it drew;")
    assert slots.waits_line({}) is None and slots.waits_line({"waits_on": {"settings": []}}) is None
    assert slots.waits_line(None) is None


# --------------------------------------------------------------------------------------------------------- the turn

@quickjs
def test_THE_TURN_a_planner_ships_in_one_call_with_no_warning(model, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dsv, "verify_js", REAL_CHECK)                    # the shared fixture stubs it: the real one here
    monkeypatch.setattr(dsv, "read_bars", lambda *a, **k: list(BARS))
    monkeypatch.setattr(dsv, "read_history", lambda *a, **k: list(BARS))
    reply = "Type each trade's ticker, entry, stop and shares in the settings; the open one's entry and stop are drawn."
    model["answers"] += [{"disposition": "script", "name": "Open trades", "source": MATCHED, "reply": reply}]
    trace = {}
    out = _turn(ASK, trace)
    assert out["ok"] and len(model["messages"]) == 1 and "verify_repaired" not in trace["js"]
    assert out["verified"]["ok"] and out["verified"]["findings"] == []
    assert "filled in a sample on AAPL and it drew" in out["reply"]
    assert "draw nothing" not in out["reply"] and "not shown on the chart" not in out["reply"]
