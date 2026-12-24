"""A FINDING SENDS A BUILD BACK ONLY FOR WHAT THE RUN ACTUALLY SHOWED (2026-12-22, `door_false_findings`).

Four self-check findings that were false and each undid a right first build. For each: the case that used to fire and
no longer does, and the control where the finding is right and still fires. Every fixture here is written for this file.
"""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import ask_part_evidence, ask_parts
from api.services import door_false_findings as ff
from api.services import door_repair_choice
from api.services import door_self_verify as dsv
from api.services import door_table_blanks as tb
from api.services import script_server_lane as ssl

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "AAPL", "tf": "D"}


def _bars(n=120, start=dt.date(2024, 1, 2), vol=lambda i: 5e7 + (i % 7) * 1e6):
    out, day = [], start
    while len(out) < n:
        if day.weekday() < 5:
            i = len(out)
            c = 100 + (i % 11) - 5
            out.append({"t": day.year * 10000 + day.month * 100 + day.day, "o": c, "h": c + 1, "l": c - 1, "c": c,
                        "v": vol(i)})
        day += dt.timedelta(days=1)
    return out


def codes(fs):
    return [f.code for f in fs]


# ------------------------------------------------------------------ 1. a table row dated before the run's first bar

#: a table of dated windows: each row's move from the close before the window to its last close, n/a when the run
#: holds no bar of that window
def _windows(*days):
    rows = ", ".join(f"['{name}', '{a}', '{b}']" for name, a, b in days)
    return ("indicator({ name: 'Dated windows', pane: 'price', outputs: { v: { type: 'value', label: 'Close' } },\n"
            "  compute(bar) {\n"
            f"    const W = [{rows}], st = bar.state\n"
            "    st.w = st.w || W.map(() => ({}))\n"
            "    const day = bar.session.day\n"
            "    W.forEach((w, i) => { const s = st.w[i]\n"
            "      if (day < w[1]) s.before = bar.close; else if (day <= w[2]) { s.last = bar.close; s.high = Math.max(s.high || 0, bar.high) } })\n"
            "    if (bar.isLast) {\n"
            "      const rows = [['Window', 'Dates', 'Move', 'High']]\n"
            "      W.forEach((w, i) => { const s = st.w[i], ok = s.before != null && s.last != null\n"
            "        rows.push([w[0], w[1] + ' to ' + w[2], ok ? ((s.last / s.before - 1) * 100).toFixed(2) + '%' : 'n/a',\n"
            "                   ok ? s.high.toFixed(2) : 'n/a']) })\n"
            "      bar.table('win', null, rows)\n"
            "    }\n"
            "    return { v: bar.close }\n"
            "  } })")


#: the run below starts 2024-01-02: six windows years before it, two inside it
OLD_AND_NEW = _windows(("Spring 1999", "1999-04-05", "1999-04-09"), ("Spring 2003", "2003-04-07", "2003-04-11"), ("Spring 2007", "2007-04-09", "2007-04-13"),
                       ("Spring 2011", "2011-04-04", "2011-04-08"), ("Spring 2015", "2015-04-06", "2015-04-10"),
                       ("Spring 2019", "2019-04-08", "2019-04-12"), ("Spring 2024", "2024-04-08", "2024-04-12"),
                       ("Summer 2024", "2024-06-03", "2024-06-07"))
#: every window after the newest bar: n/a on the member's chart too, whatever its depth
ALL_AHEAD = _windows(("A", "2031-04-07", "2031-04-11"), ("B", "2032-04-05", "2032-04-09"),
                     ("C", "2033-04-04", "2033-04-08"))


def _table(*rows):
    return [{"kind": "table", "id": "js:t", "cells": [{"row": r, "col": c, "props": {"text": t}}
                                                       for r, row in enumerate(rows) for c, t in enumerate(row)]}]


@quickjs
def test_THE_CASE_rows_dated_before_the_runs_first_bar_are_not_a_finding():
    run = ssl.run(OLD_AND_NEW, _bars())
    read = run["drawings"]["blank"]
    assert read["blank"] == 12 and read["unseen"] == 12, read            # six old windows, two blank cells each
    record = dsv.run_record(run["meta"], run["columns"], run["drawings"])
    assert tb.mostly_blank(record) == []
    assert tb.said_with("It draws a table.", record) == "It draws a table."


@quickjs
def test_CONTROL_rows_dated_inside_or_after_the_run_that_read_na_still_are():
    run = ssl.run(ALL_AHEAD, _bars())
    assert run["drawings"]["blank"] == {"table": "win", "values": 3, "blank": 6}
    found = tb.mostly_blank(dsv.run_record(run["meta"], run["columns"], run["drawings"]))
    assert codes(found) == ["table-blank"] and "6 of the 9 values" in found[0].sentence


@quickjs
def test_the_kill_switch_restores_the_finding_on_old_rows(monkeypatch):
    monkeypatch.setenv(ff.ENV, "off")
    run = ssl.run(OLD_AND_NEW, _bars())
    assert run["drawings"]["blank"] == {"table": "win", "values": 12, "blank": 12}
    found = tb.mostly_blank(dsv.run_record(run["meta"], run["columns"], run["drawings"]))
    assert codes(found) == ["table-blank"] and ff.HISTORY_DETAIL not in found[0].detail


def test_only_the_old_rows_are_set_aside_and_the_rest_is_judged_on_its_own():
    bars = _bars(30)
    mixed = _table(["Event", "Dates", "Move"], ["a", "2009-03-02", "n/a"], ["b", "2012-03-05", "n/a"],
                   ["c", "2024-01-08", "n/a"], ["d", "2024-01-15", "n/a"], ["e", "2024-01-22", "n/a"],
                   ["f", "2024-01-29", "1.2%"])
    read = tb.blanks(mixed, bars)
    assert read == {"table": "js:t", "values": 5, "blank": 5, "unseen": 2}
    found = tb.mostly_blank({"drawings": {"blank": read}})
    assert codes(found) == [] and tb._counted(read) == (3, 5)             # 3 blanks among 5 values: a gap, as before
    worse = _table(["Event", "Move", "High"], ["2009-03-02", "n/a", "n/a"], ["2024-01-08", "n/a", "n/a"],
                   ["2024-01-15", "n/a", "n/a"], ["2024-01-22", "1.2%", "n/a"])
    found = tb.mostly_blank({"drawings": {"blank": tb.blanks(worse, bars)}})
    assert codes(found) == ["table-blank"] and "5 of the 6 values" in found[0].sentence
    assert ff.HISTORY_DETAIL in found[0].detail and tb.DETAIL_ONE_ROW in found[0].detail
    assert "never shorten a lookback" in dsv.repair_note({}, found)


def test_which_rows_are_before_the_run():
    first = ff.first_day(_bars(5))
    assert first == "2024-01-02"
    assert ff.row_before(["Vote", "2023-12-29 to 2024-01-05", "n/a"], first)          # starts before the first bar
    assert ff.row_before(["2019", "n/a", "n/a"], first) and ff.row_before(["x", "2023-12", "n/a"], first)
    assert not ff.row_before(["Vote", "2024-01-02 to 2024-01-05", "n/a"], first)      # the first bar's own day
    assert not ff.row_before(["2024", "n/a"], first) and not ff.row_before(["x", "2024-01", "n/a"], first)
    assert not ff.row_before(["Shares", "2019", "n/a"], first)                        # a year that is a value, not a row
    assert not ff.row_before(["Stop", "n/a", "n/a"], first) and not ff.row_before(["2019", "n/a"], None)
    assert ff.first_day([{"t": 1704205800}]) == "2024-01-02" and ff.first_day([]) is None and ff.first_day(None) is None
    # with no bars handed over nothing is set aside
    read = tb.blanks(_table(["2009-03-02", "n/a"], ["2010-03-02", "n/a"], ["2011-03-02", "n/a"]))
    assert {k: read[k] for k in ("table", "values", "blank")} == {"table": "js:t", "values": 0, "blank": 3}
    assert "unseen" not in read


# ------------------------------------------------------------------ 2. the member's level behind a constant scale

ASK = "Mark every day that trades over 9 million shares with a dot above the bar"
HEAVY = _bars()                                            # every bar over 9 million
MIXED = _bars(vol=lambda i: 2e7 if i % 3 == 0 else 4e6)    # a third of the bars over 9 million


def _build(cond: str, default: float = 9, before: str = "") -> str:
    return ("indicator({ name: 'Heavy days', pane: 'own',\n"
            f"  inputs: {{ volM: {{ type: 'float', default: {default}, min: 0, label: 'Volume, millions' }} }},\n"
            "  outputs: { big: { type: 'marker', label: 'Heavy day', position: 'value', shape: 'circle' },\n"
            "             v: { type: 'histogram', label: 'Volume', format: 'volume' } },\n"
            "  compute(bar) {\n"
            f"    {before}\n"
            f"    const big = {cond}\n"
            "    return { big: big ? 1 : null, v: bar.volume }\n"
            "  } })")


MILLIONS = _build("bar.volume > bar.input.volM * 1e6")
SPELLINGS = (_build("(bar.input.volM * 1000000) < bar.volume"), _build("bar.volume / 1e6 > bar.input.volM"),
             _build("bar.volume >= 1e6 * bar.input.volM"),
             _build("bar.volume > level", before="const level = bar.input.volM * 1e6"),
             _build("bar.volume > I.volM * 1e6", before="const I = bar.input"),
             _build("typeof v === 'number' && v > bar.input.volM * 1e6", before="const v = bar.volume"))


@quickjs
def test_THE_CASE_a_setting_in_millions_is_the_members_own_level():
    v = dsv.verify_js(MILLIONS, ASK, CHART, bars=HEAVY)
    assert v.ran and "fires-every-bar" not in codes(v.findings), v.findings
    assert dsv.LEVEL_EVERY_BAR in codes(v.advice)
    said = dsv.advice_line(v)
    assert said and "9,000,000 you named" in said and dsv.member_safe(said)


@quickjs
@pytest.mark.parametrize("build", SPELLINGS)
def test_the_same_level_however_the_scale_is_written(build):
    v = dsv.verify_js(build, ASK, CHART, bars=HEAVY)
    assert "fires-every-bar" not in codes(v.findings) and dsv.LEVEL_EVERY_BAR in codes(v.advice)


@quickjs
def test_the_kill_switch_sends_the_scaled_build_back_as_before(monkeypatch):
    monkeypatch.setenv(ff.ENV, "off")
    v = dsv.verify_js(MILLIONS, ASK, CHART, bars=HEAVY)
    assert "fires-every-bar" in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)


@quickjs
@pytest.mark.parametrize("build", [
    _build("bar.volume > bar.input.volM * 1e6", default=5),            # 5 million: a number the member never wrote
    _build("bar.volume > bar.input.volM * 1e3"),                       # 9 thousand: not the member's 9 million
    _build("bar.volume > bar.input.volM * 1e6 || bar.close > 0"),      # the mark does not follow the level
    _build("bar.volume > 9e6 && bar.close > bar.input.volM * 1e6 - 1e9"),   # the setting is not what volume is held to
])
def test_CONTROL_a_scaled_setting_that_is_not_the_members_level_is_still_repaired(build):
    v = dsv.verify_js(build, ASK, CHART, bars=HEAVY)
    assert "fires-every-bar" in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)


@quickjs
def test_CONTROL_a_level_the_bars_are_not_past_every_day_changes_nothing():
    v = dsv.verify_js(MILLIONS, ASK, CHART, bars=MIXED)
    assert "fires-every-bar" not in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)


def test_which_comparisons_are_read_as_scaled():
    read = lambda s: ff.scaled(door_repair_choice.settings_spelled_out(s))      # noqa: E731
    assert read("x = bar.volume > bar.input.volM * 1e6\n return x") == [("volume", ">", "volM", 1e6)]
    assert read("x = bar.close < bar.input.pct / 100;") == [("close", "<", "pct", 0.01)]
    assert read("x = (bar.input.volM * 1_000_000) <= bar.volume") == [("volume", ">=", "volM", 1e6)]
    assert read("const v = bar.volume\nconst x = isFinite(v) && v > bar.input.volM") == [("volume", ">", "volM", 1.0)]
    assert read("let v = bar.volume\nv = v * 2\nconst x = v > bar.input.volM") == []     # a name given twice is not the field
    # only a numeric literal is a scale, and only when the comparison ends there
    for longer in ("x = bar.volume > bar.input.volM * 1e6 * k", "x = bar.volume > bar.input.volM * k",
                   "x = avg * bar.volume > bar.input.volM * 1e6", "x = bar.volume > bar.input.volM * 1e6\n  * k",
                   "x = bar.volume > bar.input.volM * 0", "f = () => bar.volume >> bar.input.volM * 2",
                   "let l = bar.input.volM * 1e6; l = l * 2; x = bar.volume > l", "x = bar.volume > bar.input.volM"):
        assert read(longer) == [], longer
    # a scaled reading stands in place of the plain reading of the same comparison; the others are kept at 1
    plain = [("volume", ">", "volM"), ("close", "<", "stop")]
    assert ff.with_scaled("x = bar.volume > bar.input.volM * 1e6\n", plain) == [("close", "<", "stop", 1.0),
                                                                              ("volume", ">", "volM", 1e6)]


# ------------------------------------------------------------------ 3. the drawings repair in the lane's own calls

NONE_DRAWN = [dsv.Finding("drawings-none", "", "its labels and boxes draw nothing on any of these bars")]
FACTS = {"bars": 1500, "sym": "GS", "tf": "D"}
PINE_CALLS = ("plotshape", "plotchar", "label.new", "line.new", "box.new", "var label", "label.set_xy")


def test_THE_CASE_a_javascript_writer_is_told_to_draw_in_javascript_and_keep_the_rule():
    note = dsv.repair_note(FACTS, NONE_DRAWN)
    assert note.startswith("[js:verify]") and ff.JS_DRAWINGS_REPAIR_HINT in note
    assert not any(call in note for call in PINE_CALLS), note
    for said in ("`marker` output", "bar.label", "bar.line", "bar.box", "Keep the member's detection rule",
                 "send the same build unchanged"):
        assert said in note
    assert len(ff.JS_DRAWINGS_REPAIR_HINT.split()) <= 70


def test_the_javascript_calls_it_names_are_the_lanes_own():
    import pathlib
    contract = (pathlib.Path(ssl.__file__).parents[1] / "data" / "script_lane_contract.md").read_text(encoding="utf-8")
    for call in ("bar.label(", "bar.line(", "bar.box(", "type: 'marker'"):
        assert call in contract


@pytest.mark.parametrize("lane", ["script", "formula"])
def test_CONTROL_the_pine_writer_still_reads_the_pine_calls(lane):
    note = dsv.repair_note(FACTS, NONE_DRAWN, lane=lane)
    assert dsv.DRAWINGS_REPAIR_HINT in note and ff.JS_DRAWINGS_REPAIR_HINT not in note


def test_CONTROL_a_finding_that_is_not_about_drawings_carries_neither():
    note = dsv.repair_note(FACTS, [dsv.Finding("never-fires", "up", "`Up` never fired")])
    assert ff.JS_DRAWINGS_REPAIR_HINT not in note and dsv.DRAWINGS_REPAIR_HINT not in note
    assert "Fix exactly that and keep everything else." in note


def test_the_kill_switch_restores_the_one_wording(monkeypatch):
    monkeypatch.setenv(ff.ENV, "off")
    note = dsv.repair_note(FACTS, NONE_DRAWN)
    assert dsv.DRAWINGS_REPAIR_HINT in note and ff.JS_DRAWINGS_REPAIR_HINT not in note


# ------------------------------------------------------------------ 4. a part that names a table's layout

GRID_ASK = ("Quarterly returns grid as a table for the last 8 years, one column per quarter, tint each box by its "
            "return from red to green, and a yearly total at the end")
#: the table has its four quarter columns: an array of header cells, and nowhere the word
GRID = """indicator({ name: 'Quarterly returns', pane: 'price',
  inputs: { years: { type: 'int', default: 8, label: 'Years shown' } },
  outputs: { ytd: { type: 'value', label: 'Year so far %' } },
  compute(bar) {
    const q = bar.ta.periodReturn('Q'), y = bar.ta.periodReturn('Y')
    if (!bar.isLast) return { ytd: null }
    const head = ['Year', 'Q1', 'Q2', 'Q3', 'Q4', 'Total']
    const tint = (v) => ({ text: v.toFixed(1) + '%', bg: v >= 0 ? '#1b5e20' : '#b71c1c' })
    bar.table('grid', null, [head, [String(bar.session.day.slice(0, 4)), tint(q), '', '', '', tint(y)]])
    return { ytd: y }
  } })"""
#: (merge with #6025) the tests of this section that call `ask_parts.missing` and expect a finding test THIS layer, the
#: wording test, so they run with #6025's evidence gate off; with it on (the default) a part naming a column names no
#: kind a program declares and is never a finding (see the CONTRADICTION test below)
@pytest.fixture
def wording_only(monkeypatch):
    monkeypatch.setenv(ask_part_evidence.STRICT_ENV, "off")


#: the same reads with no table at all: four lines
NO_TABLE = """indicator({ name: 'Quarterly returns', pane: 'own',
  inputs: { years: { type: 'int', default: 8, label: 'Years shown' } },
  outputs: { ret: { type: 'line', label: 'Quarterly return %' }, tot: { type: 'line', label: 'Yearly total %' } },
  compute(bar) {
    const tint = bar.ta.periodReturn('Q')
    return { ret: tint, tot: bar.ta.periodReturn('Y') }
  } })"""


def test_THE_CASE_a_tables_columns_are_not_looked_for_as_a_word():
    assert "one column per quarter" in ask_parts.checklist(GRID_ASK)
    assert ask_parts.missing(GRID, GRID_ASK) == []


def test_THE_CASE_a_tables_columns_are_not_looked_for_with_the_wording_test_alone(wording_only):
    """With #6025's gate on it clears this part on its own; this layer is what clears it with the gate off."""
    assert ask_parts.missing(GRID, GRID_ASK) == []


def test_CONTROL_with_no_table_drawn_the_column_part_is_still_missing(wording_only):
    found = ask_parts.missing(NO_TABLE, GRID_ASK)
    assert [(f.code, f.key) for f in found] == [("part-missing", "one column per quarter")]


def test_CONTROL_what_the_columns_hold_is_still_looked_for(wording_only):
    by_sector = GRID_ASK.replace("one column per quarter", "one column per sector")
    found = ask_parts.missing(GRID, by_sector)
    assert [(f.code, f.key) for f in found] == [("part-missing", "one column per sector")]


def test_the_kill_switch_restores_the_missing_column(monkeypatch, wording_only):
    monkeypatch.setenv(ff.ENV, "off")
    assert [f.key for f in ask_parts.missing(GRID, GRID_ASK)] == ["one column per quarter"]


def test_CONTROL_columns_that_are_not_a_tables_are_still_looked_for(wording_only):
    """"Columns" is also how a trader says histogram bars: with no table asked for, a table the build happens to draw
    excuses nothing."""
    bars_ask = "Quarterly returns for the last 8 years, quarterly columns under price, and a yearly total"
    assert "quarterly columns under price" in ask_parts.checklist(bars_ask)
    assert [f.key for f in ask_parts.missing(GRID, bars_ask)] == ["quarterly columns under price"]


@pytest.mark.parametrize("source,ask", [
    (NO_TABLE, GRID_ASK),
    (GRID, GRID_ASK.replace("one column per quarter", "one column per sector")),
    (GRID, "Quarterly returns for the last 8 years, quarterly columns under price, and a yearly total"),
])
def test_CONTRADICTION_with_the_evidence_gate_on_a_column_part_is_never_a_finding(source, ask):
    """(merge of #6043 with #6025, 2026-12-22) The two rules disagree here: this PR's wording test calls each of these
    parts missing (the controls above, gate off), #6025's gate clears them because "column" names nothing a program
    declares. With both on, the gate decides: no finding. Pinned so a change to either side shows up here."""
    assert ask_parts.missing(source, ask) == []


def test_layout_words_are_dropped_only_for_an_asked_table_that_is_drawn():
    ask, draws = "a table of returns, one column per quarter", "bar.table('t', null, rows)"
    assert ff.layout_dropped(["column"], draws, ask) is None
    assert ff.layout_dropped(["column", "sector"], draws, ask) == ["sector"]
    assert ff.layout_dropped(["column"], "table.new(position.top_right, 2, 2)", ask) is None
    assert ff.layout_dropped(["column"], "return { v: bar.close }", ask) == ["column"]
    assert ff.layout_dropped(["column"], draws, "show volume as columns") == ["column"]
    assert ff.layout_dropped(["sector"], draws, ask) == ["sector"]
