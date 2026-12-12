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
