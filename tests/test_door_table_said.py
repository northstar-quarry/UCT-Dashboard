"""(2026-12-25) A TABLE THE BUILD DREW IS ALWAYS SAID (`door_table_said`).

A position sizer's reply described its entry and stop lines and never said that a sizing table sat on the chart; a
backtest's results table went unmentioned because its own door line is routine and never said. The run's own table
(`script_server_lane.run`) gives the row names; one plain line says them when the reply names no table and the table is
new on this turn. Positives and controls; the line is UCT's own, kept in view by the dock (`foldReply.js`).
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import door_self_verify as dsv
from api.services import door_table_said as ts
from api.services import reply_claims
from api.services import script_server_lane as ssl

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(20)]
#: a sizing table with a title row and seven rows, and a stop line
SIZER = """indicator({ name: 'Sizer', pane: 'price',
  inputs: { risk: { type: 'float', default: 1, label: 'Risk %' } },
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.isLast) {
      const stop = bar.low - 1, n = bar.size({ account: 50000, riskPct: bar.input.risk, stop })
      bar.rows('size', null, [['Entry', bar.close, 'price'], ['Stop', stop, 'price'], ['Risk per share', bar.close - stop, 'price'],
        ['Shares', n, 'shares'], ['Position', n * bar.close, 'big'], ['Account', 50000, 'big'], ['Capped', false]],
        { header: ['Sizing', 'Value'] })
      bar.line('stop', bar.index - 5, stop, bar.index, stop, { color: '#ef4444' })
    }
    return { v: bar.close }
  } })"""
WRITER = ("A red line marks the stop one point under today's low, and the share count risks 1% of a $50,000 account. "
          "Want an alert when price reaches the stop?")


def _table(*rows):
    return [{"kind": "table", "id": "js:t", "cells": [{"row": r, "col": c, "props": {"text": t}}
                                                       for r, row in enumerate(rows) for c, t in enumerate(row)]}]


def _record(*tables):
    return {"drawings": {"tables_listed": list(tables)}}


def test_THE_CASE_a_sizing_table_the_reply_never_names_is_said_before_the_offer():
    run = ssl.run(SIZER, BARS)
    assert run["drawings"]["tables_listed"] == [["Entry", "Stop", "Risk per share", "Shares", "Position", "Account",
                                                 "Capped"]]
    record = dsv.run_record(run["meta"], run["columns"], run["drawings"])
    trace = {}
    out = ts.said_with(WRITER, record, None, 1200, trace)
    line = "On the chart: a table lists Entry, Stop, Risk per share, Shares, and 3 more."
    assert line in out and out.endswith("Want an alert when price reaches the stop?")
    assert out.count("table") == 1 and trace == {"table_said": True}
    assert reply_claims.DOOR_LINE.search(line)                    # UCT's own words: never judged as the writer's


def test_a_table_of_up_to_four_rows_is_named_whole():
    assert ts.line_for(["Trades", "Win rate", "Profit factor"]) == \
        "On the chart: a table lists Trades, Win rate and Profit factor."
    assert ts.line_for(["Trades", "Win rate", "Profit factor", "Max drawdown"]) == \
        "On the chart: a table lists Trades, Win rate, Profit factor and Max drawdown."
    assert ts.line_for(["Status"]) == "On the chart: a table lists Status."


def test_a_table_whose_rows_are_dates_or_numbers_is_said_by_its_row_count():
    assert ts.line_for(["3 Jan 2025", "7 Feb 2025", "2 Mar 2025", "Total"]) == "On the chart: a table of 4 rows."
    assert ts.line_for(["2025-01-03", "2025-02-07", "Mar 7, 2025"]) == "On the chart: a table of 3 rows."
    assert ts.line_for(["2025-01-03"]) is None
    # CONTROL: a name that holds a number is a name ("Shares @ 0.25%")
    assert ts.line_for(["Shares @ 0.25%", "Shares @ 0.5%", "Shares @ 1%"]) == \
        "On the chart: a table lists Shares @ 0.25%, Shares @ 0.5% and Shares @ 1%."


@pytest.mark.parametrize("rows, names", [
    ((("Sizing", "Value"), ("Entry", "10.50"), ("Stop", "9.00")), ["Entry", "Stop"]),        # a two-column title row
    ((("Risk", "Shares", "Value"), ("0.5%", "120", "$1,200"), ("1%", "240", "$2,400")), ["0.5%", "1%"]),   # column titles
    ((("Entry", "10.50"), ("Stop", "9.00")), ["Entry", "Stop"]),                            # no title row
    ((("Side", "Long"), ("Entry", "10.50")), ["Side", "Entry"]),                            # CONTROL: a word value is a row
    ((("Trades", "29"), ("Win rate", "41%")), ["Trades", "Win rate"]),
])
def test_the_title_row_is_left_out_and_every_other_row_is_named(rows, names):
    assert ts.first_column(_table(*rows)) == [names]


@pytest.mark.parametrize("names", ["A table in the corner gives the shares to buy.", "Its top row is the biggest losing streak."])
def test_CONTROL_a_reply_that_names_the_table_is_left_as_it_is(names):
    said = names + " " + WRITER
    assert ts.said_with(said, _record(["Entry", "Stop"]), None, 1200, {}) == said


def test_CONTROL_a_run_that_drew_no_table_is_left_as_it_is():
    trace = {}
    assert ts.said_with(WRITER, {"drawings": {"count": 1, "kinds": ["line"]}}, None, 1200, trace) == WRITER
    assert ts.said_with(WRITER, _record(), None, 1200, trace) == WRITER
    assert ts.said_with(WRITER, None, None, 1200, trace) == WRITER and trace == {}


def test_two_closes_in_a_row_is_no_word_for_a_table():
    said = "A blue arrow marks an entry after two closes in a row above the channel. " + WRITER
    assert "a table lists Entry and Stop" in ts.said_with(said, _record(["Entry", "Stop"]), None, 1200, {})


def test_an_edit_says_a_table_only_when_it_is_new_on_this_turn():
    before_with = "indicator({ compute(bar) { bar.rows('t', null, [['Entry', 1]]); return {} } })"
    before_without = "indicator({ compute(bar) { bar.line('s', 0, 1, 1, 1); return {} } })"
    assert ts.said_with(WRITER, _record(["Entry", "Stop"]), before_with, 1200, {}) == WRITER
    assert "a table lists Entry and Stop" in ts.said_with(WRITER, _record(["Entry", "Stop"]), before_without, 1200, {})


def test_SWITCH_OFF_the_reply_is_as_it_was(monkeypatch):
    monkeypatch.setenv(ts.ENV, "off")
    assert ts.said_with(WRITER, _record(["Entry", "Stop"]), None, 1200, {}) == WRITER


def test_the_run_record_keeps_the_row_names():
    run = ssl.run(SIZER, BARS)
    assert dsv.run_record(run["meta"], run["columns"], run["drawings"])["drawings"]["tables_listed"][0][:2] == \
        ["Entry", "Stop"]


def test_the_trace_tag_is_a_route_name():
    from api.services import definition_conversation as dconv
    assert "table_said" in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {"table_said": True}}) == "js:table_said"


# ── in the turn, with a stand-in writer and a stand-in check ──────────────────────────────────────────────────────
@pytest.fixture
def lane(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"answers": [], "verdict": None}

    def fake(messages):
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0,
                                cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: seen["verdict"])
    return seen


def _turn(lane, reply):
    from api.services import script_js_conversation as sjs
    run = ssl.run(SIZER, BARS)
    lane["verdict"] = dsv.Verdict(ran=True, facts={}, findings=[], advice=[],
                                  record=dsv.run_record(run["meta"], run["columns"], run["drawings"]))
    lane["answers"].append({"disposition": "script", "name": "Sizer", "source": SIZER, "reply": reply})
    trace = {}
    out = sjs.js_turn("size a position off a stop under today's low", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                      cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)
    return out, trace


def test_IN_THE_TURN_the_table_is_said_once_and_the_offer_stays_last(lane):
    out, trace = _turn(lane, WRITER)
    assert out["ok"] and out["reply"].count("On the chart: a table lists Entry, Stop") == 1, out["reply"]
    assert out["reply"].rstrip().endswith("?") and trace["js"]["table_said"] is True
    assert out["reply"] == out["envelope"]["reply"]


def test_IN_THE_TURN_CONTROL_a_reply_that_names_the_table_gains_nothing(lane):
    out, trace = _turn(lane, "A table on the chart sizes the position off a stop under today's low.")
    assert "a table lists" not in out["reply"] and "table_said" not in trace["js"]
