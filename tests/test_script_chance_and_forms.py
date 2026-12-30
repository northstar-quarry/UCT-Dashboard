"""(2026-12-30) A JavaScript indicator's chance and two of its forms, on the server: the same numbers as the chart.

The browser's half is ``app/src/components/chart/engine/jsLaneChanceAndForms.test.js`` (CF4 holds the same two numbers)."""
import math

import pytest

from api.services import script_server_lane as ssl

BARS = [{"t": 1700000000 + i * 86400, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000.0}
        for i, c in enumerate(100 + 10 * math.sin(i / 3) + 3 * math.sin(i / 1.3) for i in range(80))]


def _run(body, bars=BARS):
    return ssl.run("indicator({ outputs: { x: {} }, compute(bar) { %s } })" % body, bars)["columns"]["x"]


def _first_chance(seconds):
    """The first number of the bar at ``seconds``, worked out here: FNV-1a over its time, then one step of mulberry32."""
    h, m = 2166136261, 0xFFFFFFFF
    for k in range(4):
        h = ((h ^ ((seconds >> (8 * k)) & 255)) * 16777619) & m
    a = (h + 0x6D2B79F5) & m
    v = ((a ^ (a >> 15)) * (1 | a)) & m
    v = (((v + (((v ^ (v >> 7)) * (61 | v)) & m)) & m) ^ v) & m
    return (v ^ (v >> 14)) / 4294967296


def test_a_bars_chance_is_worked_out_from_its_own_time():
    got = _run("return { x: Math.random() }")
    assert got == pytest.approx([_first_chance(b["t"]) for b in BARS], abs=1e-12)
    assert [round(v, 12) for v in got[:2]] == [0.634592087008, 0.547726689838]


def test_a_bar_keeps_its_chance_when_the_window_moves():
    whole = _run("return { x: Math.random() }")
    assert _run("return { x: Math.random() }", BARS[30:]) == whole[30:]


def test_a_program_that_uses_chance_settles():
    """An alert is armed only on a value a bar keeps: the run as it is now and as later bars leave it are the same."""
    src = "indicator({ outputs: { x: {} }, compute(bar) { return { x: Math.random() } } })"
    assert ssl.run(src, BARS)["columns"]["x"] == ssl.run(src, BARS, settled=True)["columns"]["x"]


def test_a_pivot_in_pines_order_is_the_pivot_in_ours():
    ours = _run("return { x: bar.ta.pivothigh(4, 3, 'close') }")
    assert sum(v is not None for v in ours) > 2
    assert _run("return { x: bar.ta.pivothigh('close', 4, 3) }") == ours
    assert _run("return { x: bar.ta.pivothigh(bar.close, 4, 3) }") == ours


def test_an_async_compute_is_refused_by_name():
    with pytest.raises(ssl.ScriptRefused, match="compute\\(bar\\) is async"):
        ssl.run("indicator({ outputs: { x: {} }, async compute(bar) { return { x: 1 } } })", BARS)
