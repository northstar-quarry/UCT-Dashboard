"""(2026-12-12, lane V) An alert on a JavaScript indicator whose value depends on where the history starts says so."""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="no quickjs here")

BARS = [{"t": 1_000_000_000 + 86400 * i, "o": 10 + i % 7, "h": 12 + i % 7, "l": 9, "c": 10 + i % 7, "v": 100} for i in range(1200)]


def _note(body, bars=BARS):
    source = "indicator({ outputs: { a: {} }, compute(bar) { %s } })" % body
    doc = {"id": "u_s", "compute": {"kind": "script", "source": source}, "plots": [{"key": "a", "style": "line"}], "inputs": []}
    plots, note = aus._admit_script_definition({}, "u_s", doc, bars, None, "D")
    assert plots
    return note


def test_A_RUNNING_TOTAL_says_the_alert_starts_at_the_newest_5000_bars():
    assert _note("bar.state.n = (bar.state.n || 0) + 1; return { a: bar.state.n }") == ssl.STARTS_NOTE


def test_CONTROL_an_average_and_a_short_history_say_nothing():
    assert _note("return { a: bar.ta.sma('close', 50) }") is None
    assert _note("return { a: bar.ta.ema('close', 50) }") is None
    assert _note("bar.state.n = (bar.state.n || 0) + 1; return { a: bar.state.n }", BARS[:400]) is None


def test_IT_STANDS_BESIDE_the_drawings_note():
    note = _note("bar.state.n = (bar.state.n || 0) + 1; bar.label('x', bar.index, 1, 'a'); return { a: bar.state.n }")
    assert note == f"{ssl.DRAWINGS_NOTE}; {ssl.STARTS_NOTE}"


def test_THE_SENTENCE_names_the_window_the_lane_reads():
    assert f"{ssl.MAX_BARS:,} bars" in ssl.STARTS_NOTE


@pytest.mark.parametrize("shift", [0, 2])
def test_A_USED_FORMULA_SETTLED_BY_LATER_BARS_says_the_alert_may_never_fire(shift):
    from api.services import definition_uses as du
    from api.services import user_definitions
    tree = {"type": "call", "name": "pivotlow",
            "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 2}, {"type": "num", "value": 2}]}
    tree = {"type": "offset", "value": shift, "args": [tree]} if shift else tree
    use = {"alias": "Swing", "name": "Swing low", "def_id": "u_00000000f4a1", "version": 1, "output": "value",
           du.COPY_TREE: tree, "tree_hash": user_definitions.ast_hash(tree), "semantics": 2}
    doc = {"id": "u_s", "compute": {"kind": "script", "uses": [use], "source":
           "indicator({ uses: ['Swing'], outputs: { a: {} }, compute(bar) { return { a: bar.use('Swing') !== null } } })"},
           "plots": [{"key": "a", "style": "line"}], "inputs": []}
    plots, note = aus._admit_script_definition({}, "u_s", doc, BARS[:300], None, "D")
    fired = [i for i, v in enumerate(plots[0][1].column(BARS[:300], None, "D", "AAA")) if v]
    if shift:                                               # CONTROL: read when it is known, it has a value on the newest bars
        assert note is None and fired[-1] >= 293
    else:
        assert note == ssl.AHEAD_NOTE.format(name="Swing low", reach="up to 2 bars after it")
        assert max(fired) < 298                             # the last two bars never hold one: what the note is about
