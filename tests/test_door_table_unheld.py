"""(2026-12-27) A COUNT TAKEN FROM A RUN SHORTER THAN THE CHART IS NOT THE CHART'S (`door_table_blanks.with_unread`).

The check runs a daily build on about a year of bars. A row that names a longer timeframe (a monthly row) can read n/a
there because that run holds about twelve months, and be filled on the member's chart, which loads years more. The check
already knows which declared reads came back with no value (`door_self_verify.unread`). Those rows' n/a cells are set aside
(``unheld``): never the finding, and while any are, no count is said. Positives, controls, the silent case and the switch.
Every table here is our own.
"""
from __future__ import annotations

from api.services import definition_conversation as dconv
from api.services import door_self_verify as sv
from api.services import door_table_blanks as tb
from api.services import script_server_lane as ssl

HEAD = ["Frame", "Trend", "RSI", "ATR %", "Off high"]
NA4 = ["n/a"] * 4
DAILY = [{"t": 20260105 + i, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 1000} for i in range(20)]
FIFTEEN = [{"t": 1735689600 + 900 * i, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 1000} for i in range(20)]


def _table(*rows):
    return [{"kind": "table", "id": "js:t", "cells": [{"row": r, "col": c, "props": {"text": t}}
                                                       for r, row in enumerate(rows) for c, t in enumerate(row)]}]


#: a daily dashboard: two intraday rows n/a (structural), and a monthly row n/a in three cells on a short run
DASH = _table(HEAD, ["15 min", *NA4], ["Hourly", *NA4], ["Daily", "Above", "57.4", "5.5%", "-29.1%"],
              ["Weekly", "Below", "43.1", "12.1%", "-35.9%"], ["Monthly", "n/a", "n/a", "n/a", "-34.5%"],
              ["Score", "1 / 9", "", "", ""])


def _record(drawings=DASH, bars=DAILY):
    return {"outputs": {}, "drawings": {"count": 1, "blank": tb.blanks(drawings, bars)}}


def _said(record, said="A dashboard of five timeframes."):
    return tb.said_with(said, record)


# ── the case ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_a_monthly_row_the_run_holds_too_little_of_is_not_counted_and_no_count_is_said():
    rec = _record()
    assert rec["drawings"]["blank"]["above"] == {"43200": 3}
    assert _said(rec).endswith("11 of the 21 values in its table read n/a.")   # the count the member was told
    held = tb.with_unread(rec, {"M"})
    assert held["drawings"]["blank"]["unheld"] == 3 and "unheld" not in rec["drawings"]["blank"]   # a copy
    js: dict = {}
    assert tb.said_with("A dashboard of five timeframes.", held, js) == "A dashboard of five timeframes."
    assert js == {"table_unheld": True}
    assert tb.mostly_blank(held) == []


def test_THE_REPAIR_cells_on_a_short_higher_timeframe_never_send_the_table_to_repair():
    t = _table(HEAD, ["Daily", "Above", "57.4", "5.5%", "-29.1%"], ["Weekly", *NA4], ["Monthly", *NA4])
    rec = _record(t)
    assert [f.code for f in tb.mostly_blank(rec)] == ["table-blank"]          # counted, it is sent to repair
    held = tb.with_unread(rec, {"W", "M"})
    assert held["drawings"]["blank"]["unheld"] == 8 and tb.mostly_blank(held) == []
    assert _said(held) == "A dashboard of five timeframes."


def test_SILENT_when_cells_are_set_aside_even_with_certain_blanks_left_no_count_is_said():
    t = _table(HEAD, ["Daily", *NA4], ["Weekly", "n/a", "n/a", "12.1%", "-35.9%"],
               ["Monthly", "n/a", "n/a", "n/a", "-34.5%"])
    held = tb.with_unread(_record(t), {"M"})
    assert [f.code for f in tb.mostly_blank(held)] == ["table-blank"]         # the daily row's blanks are the build's
    assert _said(held) == "A dashboard of five timeframes."                    # ...but the total is the check's


# ── controls ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_CONTROL_a_read_that_held_values_leaves_its_row_counted():
    rec = _record()
    assert tb.with_unread(rec, set()) is rec and tb.with_unread(rec, None) is rec
    assert tb.with_unread(rec, {"W"}) is rec                                   # the weekly read was empty, the row full
    assert _said(tb.with_unread(rec, {"W"})).endswith("11 of the 21 values in its table read n/a.")


def test_CONTROL_another_symbol_or_a_data_read_is_no_timeframe():
    rec = _record()
    assert tb.with_unread(rec, {"QQQ", "EV-FED-T0"}) is rec


def test_CONTROL_a_row_at_or_below_the_charts_own_timeframe_is_never_set_aside():
    t = _table(HEAD, ["Daily", *NA4], ["Hourly", *NA4], ["Weekly", "Below", "43.1", "12.1%", "-35.9%"])
    rec = _record(t)
    assert "above" not in rec["drawings"]["blank"]
    assert tb.with_unread(rec, {"D", "60"}) is rec
    assert [f.code for f in tb.mostly_blank(rec)] == ["table-blank"]


def test_CONTROL_a_row_naming_two_timeframes_or_none_is_never_set_aside():
    t = _table(HEAD, ["Weekly vs monthly", *NA4], ["Breadth", *NA4], ["Daily", "Above", "57.4", "5.5%", "-29.1%"])
    rec = _record(t)
    assert "above" not in rec["drawings"]["blank"] and tb.with_unread(rec, {"W", "M"}) is rec


def test_ON_INTRADAY_bars_a_daily_and_an_hourly_row_are_higher_timeframes():
    t = _table(HEAD, ["5 min", *NA4], ["15 min", "Above", "51.0", "0.4%", "-2.0%"], ["Hourly", "n/a", "n/a", "1.1%", "-2.0%"],
               ["Daily", *NA4])
    rec = _record(t, FIFTEEN)
    assert rec["drawings"]["blank"]["above"] == {"60": 2, "1440": 4}
    assert tb.with_unread(rec, {"D"})["drawings"]["blank"]["unheld"] == 4
    assert tb.with_unread(rec, {"60", "D"})["drawings"]["blank"]["unheld"] == 6


def test_the_switch_counts_every_cell_again(monkeypatch):
    rec = _record()
    held = tb.with_unread(rec, {"M"})
    monkeypatch.setenv(tb.UNHELD_ENV, "off")
    assert tb.with_unread(rec, {"M"}) is rec
    assert _said(held).endswith("11 of the 21 values in its table read n/a.")   # an unheld read made earlier is ignored
    t = _table(HEAD, ["Daily", "Above", "57.4", "5.5%", "-29.1%"], ["Weekly", *NA4], ["Monthly", *NA4])
    assert [f.code for f in tb.mostly_blank(tb.with_unread(_record(t), {"W", "M"}))] == ["table-blank"]


# ── the check hands it over ──────────────────────────────────────────────────────────────────────────────────────────
def test_the_checks_unread_reads_mark_the_record():
    v = sv.Verdict(ran=True, record=_record())
    sv.unread(v, {"M"})
    assert v.facts["unread"] == ["M"] and v.record["drawings"]["blank"]["unheld"] == 3
    quiet = sv.Verdict(ran=True, record=_record())
    sv.unread(quiet, set())
    assert "unheld" not in quiet.record["drawings"]["blank"]


SCRIPT = """indicator({ name: 'Frames', pane: 'price', outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.isLast) {
      bar.table('d', null, [['Frame', 'Trend', 'RSI', 'Off high'], ['Hourly', 'n/a', 'n/a', 'n/a'],
        ['Daily', 'Above', '55.0', '-3.0%'], ['Weekly', 'Above', '58.1', '-6.2%'], ['Monthly', 'n/a', 'n/a', '-9.0%']])
    }
    return { v: bar.close }
  } })"""


def test_ON_A_RUN_the_runs_table_is_read_and_the_line_waits_on_what_the_check_held():
    run = ssl.run(SCRIPT, DAILY)
    record = sv.run_record(run["meta"], run["columns"], run["drawings"])
    assert record["drawings"]["blank"]["above"] == {"43200": 2}
    v = sv.Verdict(ran=True, record=record)
    sv.unread(v, {"M"})
    assert tb.said_with("Frames.", v.record) == "Frames." and tb.mostly_blank(v.record) == []


def test_the_step_is_a_route_name_above_the_colour_lines():
    flags = list(dconv.JS_STEP_FLAGS)
    assert "table_unheld" in flags and flags.index("table_unheld") < flags.index("reply_colour_words")
