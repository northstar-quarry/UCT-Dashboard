"""`bar.rows` draws a table: the checks that ask "does this program draw a table?" count it as `bar.table` is counted.

(2026-12-30) 10 of the 28 programs with a table in one rig run made it with `bar.rows`. Four checks looked for `bar.table`
alone, so such a build could be told its table is missing.
"""
import pytest

from api.services import door_false_findings, door_legend_reading, picture_parts
from api.services import script_js_conversation as sjs

ROWS = "bar.rows('t', null, [['Trades', 4, 'shares']], { header: ['Test', 'Value'] })"
TABLE = "bar.table('t', null, [['Trades', '4']])"
NONE = "bar.label('t', bar.index, bar.high, 'Trades 4')"
BOTH = pytest.mark.parametrize("draws", [ROWS, TABLE])


def _program(draws):
    return ("indicator({ name: 'P', pane: 'price', inputs: {},\n  outputs: { gap: { type: 'value', label: 'Gap %' } },\n"
            "  compute(bar) {\n    if (bar.isLast) " + draws + "\n    return { gap: bar.close - bar.open }\n  } })")


@BOTH
def test_a_table_asked_for_by_its_columns(draws):
    ask = "a table of returns, one column per quarter"
    assert door_false_findings.layout_dropped(["column", "quarter"], draws, ask) == ["quarter"]
    assert door_false_findings.layout_dropped(["column", "quarter"], NONE, ask) == ["column", "quarter"]     # CONTROL


@BOTH
def test_no_second_legend_reading(draws):
    assert door_legend_reading.readings(_program(draws)) == []
    assert door_legend_reading.readings(_program(NONE)) == ["gap"]                                           # CONTROL


@BOTH
def test_a_picture_s_table_is_not_missing(draws):
    parts = [{"part": "stats table", "kind": "table", "drawn": True}]
    assert picture_parts.missing_parts(parts, _program(draws)) == []
    assert picture_parts.missing_parts(parts, _program(NONE)) != []                                          # CONTROL


@BOTH
def test_the_line_of_what_it_draws(draws):
    assert "table" in sjs.drawn_line(_program(draws))
    assert "table" not in sjs.drawn_line(_program(NONE))                                                     # CONTROL
