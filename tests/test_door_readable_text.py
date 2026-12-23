"""(2026-12-12, lane V, dev set A) Text the door's builds put on the chart reads on what is behind it.

- A Pine cell with no `text_color` is drawn in Pine's near-black, TradingView's own default (v4, v5, v6 captures): the
  script the ASSISTANT writes names one that reads (`pine_authoring.name_cell_text_colours`); a member's own cell is
  never touched.
- A JavaScript run reports the texts whose colour the script NAMED (`script_server_lane.drawn_texts`); one it left unset
  is drawn readable by the chart (`engine/objectTextContrast.js`).
- A text the script coloured under 2:1 on its real background is ADVICE (`text-unreadable`), never a repair.
"""
from __future__ import annotations

import pathlib
import re

from api.services import door_self_verify as v
from api.services import pine_authoring as pa
from api.services import script_server_lane as ssl

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _ink(cell, new="table.new(position.top_left, 2, 2)", pre=""):
    got = pa.name_cell_text_colours(f"//@version=6\n{pre}var table t = {new}\n{cell}\n")
    m = re.search(r", text_color = ([#\w.]+)\)", got)
    return m.group(1) if m else None


def test_A_CELL_ON_THE_CHART_wears_the_charts_own_text_colour():
    """strategy-012: value cells with no background, so light and dark themes both read."""
    assert _ink('table.cell(t, 1, 0, str.tostring(close))') == "chart.fg_color"
    assert _ink('table.cell(t, 1, 0, "a", bgcolor = color.new(color.green, 80))') == "chart.fg_color"
    assert _ink('t.cell(1, 0, "a")') == "chart.fg_color"


def test_A_CELL_ON_A_PANEL_reads_on_that_panel():
    dark = "table.new(position.top_left, 2, 2, bgcolor = #1E222D)"
    assert _ink('table.cell(t, 1, 0, "a")', dark) == "#D1D4DC"
    assert _ink('table.cell(t, 1, 0, "a", bgcolor = color.yellow)', dark) == "#131722"
    assert _ink('table.cell(t, 1, 0, "a")', "table.new(position.top_left, 2, 2, panel)",
                "panel = input.color(color.white, \"Panel\")\n") == "#131722"
    assert _ink('table.cell(t, 1, 0, "a", bgcolor = close > open ? #1E222D : #363A45)') == "#D1D4DC"


def test_CONTROL_a_named_colour_an_empty_cell_and_an_unread_background_are_left():
    for cell in ('table.cell(t, 1, 0, "a", text_color = color.red)', 'table.cell(t, 1, 0, "a", 0, 0, color.red)',
                 'table.cell(t, 1, 0, "")', 'table.cell(t, 1, 0, "a", bgcolor = shade(close))',
                 'table.cell(t, 1, 0, "a", bgcolor = close > open ? #1E222D : na)',
                 '// table.cell(t, 1, 0, "a")', 'x = "table.cell(t, 1, 0, 2)"'):
        script = f"//@version=6\nvar table t = table.new(position.top_left, 2, 2)\n{cell}\n"
        assert pa.name_cell_text_colours(script) == script, cell
    assert pa.name_cell_text_colours(None) is None


def test_A_MEMBERS_OWN_CELL_is_never_touched_on_an_edit():
    prior = 'var table t = table.new(position.top_left, 2, 2)\ntable.cell(t, 0, 0, "mine")\n'
    got = pa.name_cell_text_colours(prior + 'table.cell(t, 1, 0, "new")\n', prior)
    assert got == prior + 'table.cell(t, 1, 0, "new", text_color = chart.fg_color)\n'


def test_A_TABLE_ON_NOTHING_gets_a_panel_and_a_long_one_writes_small():
    one = pa.name_table_panels('var table t = table.new(position.top_right, 2, 3)\ntable.cell(t, 0, 0, "a")\n')
    assert one == 'var table t = table.new(position.top_right, 2, 3, bgcolor = color.new(chart.bg_color, 10), '\
                  'frame_color = color.new(color.gray, 50), frame_width = 1)\ntable.cell(t, 0, 0, "a")\n'
    assert pa.name_cell_text_colours(one).endswith('"a", text_color = chart.fg_color)\n')
    long = pa.name_table_panels('t = table.new(position.top_right, 2, 12, bgcolor = #1E222D, border_width = 1)\ntable.cell(t, 0, 0, "a")\nt.cell(0, 1, "b", text_size = size.tiny)\n')
    assert '"a", text_size = size.small)' in long and 'size.tiny)' in long and "chart.bg_color" not in long and "frame" not in long


def test_A_MEMBERS_OWN_TABLE_keeps_tradingviews_clear_background():
    own = 'var table t = table.new(position.top_right, 2, 12)\ntable.cell(t, 0, 0, "a")\n'
    assert pa.name_table_panels(own, own) == own
    assert pa.name_table_panels(own + 'x = close\n', own) == own + 'x = close\n'


def test_THE_BACKDROP_is_the_charts_own_and_layers_compose():
    # CHART_DEFAULTS lives in chartDefaultValues.js (moved verbatim, Lane E2 2026-12-23; chartDefaults.js re-exports it).
    defaults = (ROOT / "app/src/components/chart/chartDefaultValues.js").read_text(encoding="utf-8")
    assert re.search(r"background: '(#\w+)'", defaults).group(1).upper() == v.CHART_BG
    assert v.backdrop([]) == v.CHART_BG
    assert v.backdrop(["#FFFFFF", "#1E222D"]) == "#1E222D"
    assert v.backdrop(["#FFFFFF00"]) == v.CHART_BG and v.backdrop(["#FFFFFF80"]) != v.CHART_BG
    assert round(v.contrast("#FFFFFF", "#000000")) == 21 and v.contrast("rgb(1,2,3)", "#000000") is None


def _cell(color, bg="#1E222D"):
    return {"texts": [{"kind": "cell", "text": "Entry", "color": color, "bg": bg}]}


def test_THE_ADVICE_near_black_on_a_dark_panel():
    found = v.check_text_contrast(_cell("#363A45"))
    assert [f.code for f in found] == ["text-unreadable"]
    assert '"Entry"' in found[0].sentence and "#1E222D" in found[0].sentence and "nothing else changes" in found[0].sentence
    assert [f.code for f in v.check_text_contrast({"texts": [{"kind": "label", "text": "x", "color": "#363A45",
                                                              "under": []}]})] == ["text-unreadable"]


def test_CONTROL_a_readable_a_light_panel_and_a_hidden_text():
    # (white on teal and on orange: the A2m canary's four label texts, which read)
    for d in (_cell("#FFFFFF", "#26A69A"), _cell("#FFFFFF", "#FF9800"), _cell("#D1D4DC"), _cell("#363A45", "#FFFFFF"), _cell("#36 3A45"), _cell("#36304500"), None, {}):
        assert v.check_text_contrast(d) == [], d


def test_THE_ADVICE_a_markers_text_in_its_own_colour():
    def meta(**spec):
        return {"pane": "price", "outputs": {"m": {"type": "marker", "label": "M", **spec}}}
    assert v.check_text_contrast(None, meta(text="BUY", color="#1B2A1B"))
    assert v.check_text_contrast(None, meta(text="BUY", textColor="#1B2A1B"))
    assert v.check_text_contrast(None, meta(text=None, color="#1B2A1B")) == []
    assert v.check_text_contrast(None, meta(text="BUY", color="#26A69A")) == []


def test_A_JAVASCRIPT_RUN_reports_only_the_colours_it_named():
    cells = [{"row": 0, "col": 0, "props": {"text": "unset"}},
             {"row": 0, "col": 1, "props": {"text": "named", "text_color": "#363A45"}}]
    drawn = ssl.drawn_texts([{"kind": "table", "props": {"bgcolor": "#1E222D"}, "cells": cells},
                             {"kind": "label", "props": {"text": "L", "textcolor": "#FFFFFF", "style": "none"}},
                             {"kind": "label", "props": {"text": "B", "textcolor": "#FFFFFF"}}])
    assert [(t["text"], t["under"]) for t in drawn] == [("named", ["#1E222D"]), ("L", []), ("B", ["#2962FF"])]
    assert "named" in v.check_text_contrast({"texts": drawn})[0].sentence


SOURCE = """indicator({ name: 'T', pane: 'price', outputs: { c: { type: 'line', label: 'C' } },
  compute(bar) { if (bar.isLast) bar.table('t', 'top_right', [[{ text: 'Entry'%s }]], { bg: '#1E222D' });
    return { c: bar.close } } })"""


def test_THE_WIRING_a_javascript_build_is_checked():
    bars = [{"t": 20240101 + i, "o": 10 + i % 5, "h": 16, "l": 9, "c": 11 + i % 5, "v": 100} for i in range(28)] * 2
    if not ssl.available():
        import pytest
        pytest.skip("no quickjs here")
    chart = {"sym": "SPY", "tf": "D"}
    bad = v.verify_js(SOURCE % ", color: '#363A45'", "a table", chart, bars=bars)
    good = v.verify_js(SOURCE % "", "a table", chart, bars=bars)
    assert bad.ran and "text-unreadable" in [f.code for f in bad.advice], (bad.skipped, bad.findings)
    # (2026-12-13, failure study M5) kept for the look round, never said to the member (its colour codes and ratio leaked)
    # and never sent back to the model
    assert bad.ok and "faint" not in (v.line_for(bad) or "") and ":1)" not in (v.line_for(bad) or "")
    assert good.ran and "text-unreadable" not in [f.code for f in good.advice], (good.skipped, good.findings)
