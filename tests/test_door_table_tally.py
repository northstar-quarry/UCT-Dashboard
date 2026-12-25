"""(2026-12-24, rig set x) THE TABLE TALLY COUNTS THE TABLE'S VALUES (`door_table_blanks`, ``DOOR_TABLE_TALLY``).

A multi-timeframe table of 16 value cells was said to read "8 of the 15 values" n/a: the header cells with a digit
("RSI 14") were counted as values and the values written in words ("Above both") were not. Positives and controls for
the header row, the words, the rows the reply already says have no value here, and the switch.

(2026-12-25) A row that is n/a throughout and names a timeframe below the run's bars is structural: it is never the
finding (no repair), and the member is still told by the line. The repair note is master's, and it names every row and
column among what it keeps. Every table here is our own.
"""
from __future__ import annotations

import pytest

from api.services import door_self_verify as sv
from api.services import door_table_blanks as tb
from api.services import script_server_lane as ssl

HEAD = ["Timeframe", "Trend", "RSI 14", "ATR 14 %", "Off 52w high"]
NA4 = ["n/a"] * 4


def _table(*rows):
    return [{"kind": "table", "id": "js:t", "cells": [{"row": r, "col": c, "props": {"text": t}}
                                                       for r, row in enumerate(rows) for c, t in enumerate(row)]}]


#: four timeframe rows, the two shorter than a day all n/a on a daily chart: 16 value cells, 8 of them n/a
MTF = _table(HEAD, ["15 min", *NA4], ["Hourly", *NA4], ["Daily", "Above both", "61.2", "Low", "-4.0%"],
             ["Weekly", "Below one", "55.0", "High", "-9.1%"])
DAILY = [{"t": 20260105 + i, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 1000} for i in range(20)]
NOT_INCLUDED = "A dashboard of four timeframes. Not included: the 15 min and hourly rows on a daily chart."


def _read(drawings=MTF, bars=DAILY):
    return tb.blanks(drawings, bars)


def _record(read):
    return {"drawings": {"blank": read}}


# ── the tally ────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_the_header_is_no_value_and_a_value_in_words_is_one():
    read = _read()
    assert (read["values"], read["blank"], read["below"]) == (8, 0, 8)     # the 8 n/a cells are the two intraday rows
    assert tb.mostly_blank(_record(read)) == []                            # structural: never sent to repair
    assert tb.said_with("A dashboard.", _record(read)).endswith("8 of the 16 values in its table read n/a.")


def test_STRUCTURAL_rows_below_the_bars_and_one_history_na_are_no_finding():
    t = _table(HEAD, ["15 min", *NA4], ["Hourly", *NA4], ["Daily", "Above both", "61.2", "Low", "n/a"],
               ["Weekly", "Below one", "55.0", "High", "-9.1%"])
    read = tb.blanks(t, DAILY)
    assert (read["blank"], read["below"], read["below_rows"]) == (1, 8, ["15 min", "Hourly"])
    assert tb.mostly_blank(_record(read)) == []
    # the member is told all nine, as the table shows them
    assert tb.said_with("A dashboard.", _record(read)).endswith("9 of the 16 values in its table read n/a.")


def test_STRUCTURAL_CONTROL_a_row_above_the_bars_that_reads_na_still_counts():
    t = _table(HEAD, ["Daily", "Above both", "61.2", "Low", "-4.0%"], ["Weekly", *NA4], ["Monthly", *NA4])
    read = tb.blanks(t, DAILY)
    assert (read["blank"], read["values"]) == (8, 4) and "below" not in read
    found = tb.mostly_blank(_record(read))
    assert [f.code for f in found] == ["table-blank"] and "8 of the 12 values" in found[0].sentence


def test_STRUCTURAL_CONTROL_on_intraday_bars_an_intraday_row_counts():
    fifteen = [{"t": 1735689600 + 900 * i, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 1000} for i in range(20)]
    t = _table(HEAD, ["5 min", *NA4], ["15 min", *NA4], ["Hourly", *NA4], ["Daily", "Above both", "61.2", "Low", "-4.0%"])
    read = tb.blanks(t, fifteen)
    assert read["below_rows"] == ["5 min"] and (read["blank"], read["below"]) == (8, 4)
    assert [f.code for f in tb.mostly_blank(_record(read))] == ["table-blank"]


def test_STRUCTURAL_CONTROL_a_row_with_one_value_is_not_structural():
    t = _table(HEAD, ["15 min", "Above both", "n/a", "n/a", "n/a"], ["Hourly", *NA4], ["Daily", "Above", "1", "2", "3"])
    read = tb.blanks(t, DAILY)
    assert read["below_rows"] == ["Hourly"] and read["blank"] == 3


def test_the_kill_switch_gives_the_first_count(monkeypatch):
    monkeypatch.setenv(tb.TALLY_ENV, "off")
    read = _read()
    assert (read["values"], read["blank"]) == (7, 8) and "rows_na" not in read   # 3 header digits in, 4 words out
    assert "below" not in read and [f.code for f in tb.mostly_blank(_record(read))] == ["table-blank"]
    assert tb.said_with(NOT_INCLUDED, _record(read)).endswith("8 of the 15 values in its table read n/a.")


@pytest.mark.parametrize("first, header", [
    (HEAD, True),
    (["Metric", "Value", "Change"], True),
    (["Status", "Setup 2 of 9"], False),               # one cell right of the first: a value row
    (["EPS", "2.10", "+12%"], False),                  # a row of values
    (["Q1", "1,250", "3x"], False),
    (["Risk", "Shares", "n/a"], False),                # a blank in it
    (["Entry", "12.50", ""], False),                   # a gap in it
])
def test_the_header_is_the_first_row_only_when_every_cell_right_of_its_first_is_a_name(first, header):
    rows = {0: dict(enumerate(first)), 1: {0: "x", 1: "1", 2: "2"}}
    assert (tb.header_row(rows) == 0) is header


def test_CONTROL_a_sizing_table_whose_share_rows_read_na_is_still_a_finding_among_rows_of_words():
    # words in rows with no number are labels and notes, not values: the three share rows are what the table is for
    t = _table(["Long entry 52.10", "Stop 53.40", "Stop above entry", ""], ["Risk %", "Risk $", "Shares", "Value $"],
               ["0.25%", "250.00", "n/a", "n/a"], ["0.5%", "500.00", "n/a", "n/a"], ["1%", "1000.00", "n/a", "n/a"])
    read = tb.blanks(t, DAILY)
    assert (read["values"], read["blank"]) == (5, 6)       # "Stop 53.40", "Stop above entry" and the three risk sums
    assert [f.code for f in tb.mostly_blank(_record(read))] == ["table-blank"]
    two = _table(["Side", "Long"], ["Entry", "52.10"], ["Stop", "53.40"], ["0.25% risk", "n/a"], ["0.5% risk", "n/a"],
                 ["1% risk", "n/a"])
    read = tb.blanks(two, DAILY)
    assert (read["values"], read["blank"]) == (2, 3) and [f.code for f in tb.mostly_blank(_record(read))] == ["table-blank"]


def test_CONTROL_a_two_column_first_row_is_never_the_header():
    t = _table(["Status", "Setup 2 of 9"], ["Setup", "2"], ["Count", "4"], ["Countdown", "-"], ["Level", "n/a"],
               ["Support", "41.20"])
    assert tb.header_row({0: {0: "Status", 1: "Setup 2 of 9"}}) is None
    read = tb.blanks(t, DAILY)
    assert (read["values"], read["blank"]) == (4, 2) and tb.mostly_blank(_record(read)) == []


def test_CONTROL_a_table_with_no_header_counts_its_first_row_and_an_empty_cell_is_neither():
    read = tb.blanks(_table(["EPS", "2.10", "Beat"], ["Sales", "n/a", ""], ["Margin", "n/a", "n/a"]))
    assert (read["values"], read["blank"]) == (2, 3)


# ── no line where the reply already says why each blank row is blank ───────────────────────────────────────────────
def test_QUIET_rows_named_under_not_included_say_no_line():
    read = _read()
    assert [r["label"] for r in read["rows_na"]] == ["15 min", "Hourly"] and all(r["below"] for r in read["rows_na"])
    assert tb.said_with(NOT_INCLUDED, _record(read)) == NOT_INCLUDED


def test_QUIET_a_timeframe_below_the_chart_the_reply_says_has_no_value_says_no_line():
    said = "The 15-minute and hourly rows read n/a on a daily chart; the daily and weekly rows are filled."
    assert tb.said_with(said, _record(_read())) == said


def test_QUIET_a_row_of_another_kind_named_under_not_included_says_no_line():
    t = _table(["Item", "Now", "Prior"], ["Dividend", "n/a", "n/a"], ["Price", "10.5", "10.1"], ["Volume", "1.2M", "1M"],
               ["Buyback", "n/a", "n/a"])
    said = "A table of the stock's figures. Not included: the dividend and buyback rows, which this fund does not report."
    read = tb.blanks(t, DAILY)
    assert [r["below"] for r in read["rows_na"]] == [False, False] and tb.mostly_blank(_record(read))
    assert "below" not in read
    assert tb.said_with(said, _record(read)) == said


@pytest.mark.parametrize("said", [
    "A dashboard with rows for 15 min, hourly, daily and weekly.",              # names them, says nothing of n/a
    "A dashboard. Not included: the 15 min row on a daily chart.",              # one of the two rows
    "A dashboard. Nothing is left out.",
    "",
])
def test_QUIET_CONTROL_a_reply_that_does_not_say_why_each_row_is_blank_keeps_the_line(said):
    out = tb.said_with(said, _record(_read()))
    assert out.endswith("8 of the 16 values in its table read n/a.")


def test_QUIET_CONTROL_a_blank_outside_those_rows_keeps_the_line():
    t = _table(HEAD, ["15 min", *NA4], ["Hourly", *NA4], ["Daily", "Above both", "n/a", "2.10%", "-4.0%"],
               ["Weekly", "Below one", "55.0", "4.80%", "-9.1%"])
    read = tb.blanks(t, DAILY)
    assert "rows_na" not in read and tb.said_with(NOT_INCLUDED, _record(read)).endswith("9 of the 16 values in its table read n/a.")


def test_QUIET_CONTROL_a_row_not_below_the_chart_needs_not_included():
    t = _table(HEAD, ["Weekly", *NA4], ["Monthly", *NA4], ["Daily", "Above both", "61.2", "2.10%", "-4.0%"])
    said = "The weekly and monthly rows read n/a here."             # says n/a, but they are above a daily chart
    read = tb.blanks(t, DAILY)
    assert [r["below"] for r in read["rows_na"]] == [False, False]
    assert tb.said_with(said, _record(read)).endswith("8 of the 12 values in its table read n/a.")
    told = "The weekly rows read n/a. Not included: the weekly and monthly rows, which need a longer history."
    assert tb.said_with(told, _record(read)) == told


def test_QUIET_the_switch_says_the_line(monkeypatch):
    read = _read()
    monkeypatch.setenv(tb.TALLY_ENV, "off")
    assert tb.said_with(NOT_INCLUDED, _record(read)).endswith("read n/a.")


@pytest.mark.parametrize("bars, minutes", [
    (DAILY, 1440),
    ([{"t": 1735689600 + 86400 * i} for i in range(10)], 1440),
    ([{"t": 1735689600000 + 900000 * i} for i in range(10)], 15),
    ([{"t": 20260105 + 7 * i} for i in range(3)], 10080),
    ([{"t": 1}], None), (None, None),
])
def test_the_bars_length_is_read_from_the_run(bars, minutes):
    assert tb._bar_minutes(bars) == minutes


def test_timeframes_are_read_as_a_reply_writes_them():
    assert tb.minutes_of("the 15-minute and hourly rows on a daily chart") == [15, 60, 1440]
    assert tb.minutes_of("4h") == [240] and tb.minutes_of("Monthly (17)") == [43200] and tb.minutes_of("Dividend") == []


# ── the repair keeps every row ──────────────────────────────────────────────────────────────────────────────────────
def test_THE_REPAIR_note_is_one_and_names_every_row_and_column_among_what_it_keeps(monkeypatch):
    t = _table(HEAD, ["Daily", "Above both", "61.2", "Low", "-4.0%"], ["Weekly", *NA4], ["Monthly", *NA4])
    note = sv.repair_note({}, tb.mostly_blank(_record(tb.blanks(t, DAILY))))
    assert "and every row and column of the table, exactly as written" in note and "in place of the blanks" in note
    assert "note row" not in note and "ONCE" not in note
    monkeypatch.setenv(tb.TALLY_ENV, "off")
    off = tb.mostly_blank(_record(tb.blanks(t, DAILY)))
    assert off[0].detail == tb.mostly_blank(_record(tb.blanks(t, DAILY)))[0].detail     # one note, either way
    assert tb.DETAIL in off[0].detail


# ── on a real run ────────────────────────────────────────────────────────────────────────────────────────────────────
DASH = """indicator({ name: 'Dash', pane: 'price', outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.isLast) {
      const na = ['n/a', 'n/a', 'n/a']
      bar.table('d', null, [['Frame', 'Trend', 'RSI 14', 'Off 52w high'], ['15 min', ...na], ['Hourly', ...na],
        ['Daily', bar.close > 10 ? 'Above' : 'Below', '55.0', '-3.0%'], ['Weekly', 'Above', '58.1', '-6.2%']])
    }
    return { v: bar.close }
  } })"""


def test_ON_A_RUN_the_table_is_counted_and_the_line_waits_on_the_reply():
    run = ssl.run(DASH, DAILY)
    read = run["drawings"]["blank"]
    assert (read["values"], read["blank"], read["below"]) == (6, 0, 6)
    assert [r["label"] for r in read["rows_na"]] == ["15 min", "Hourly"]
    record = sv.run_record(run["meta"], run["columns"], run["drawings"])
    assert tb.mostly_blank(record) == []
    assert tb.said_with(NOT_INCLUDED, record) == NOT_INCLUDED
    assert tb.said_with("A dashboard.", record) == "A dashboard. On this chart, at its default settings, 6 of the 12 values in its table read n/a."
