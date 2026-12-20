"""⭐⭐ (2026-12-19, the owner's ATR% cloud) A SCRIPT'S READ AT THE CHART'S OWN TIMEFRAME IS THE CHART'S OWN BARS, on the
server as in the browser (`scriptColumns.js::ownTimeframeRead`): an alert or the door's self-check running a program that
reads `bar.tfTa('D', 'sma', 'close', 10)` on daily bars gets the 10-day average of those bars, never a refusal, and the
door no longer sends such a build back as "not above this chart's own timeframe"."""
from __future__ import annotations

from api.services import alert_user_series as aus
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

ROWS = [{"t": 1735776000 + 86400 * i, "o": 100.0 + i, "h": 103.0 + i + i % 3, "l": 98.0 + i - i % 2, "c": 101.0 + i - i % 4,
         "v": 5000 + 37 * i} for i in range(60)]
DEF = {"id": "u_own", "compute": {"kind": "script", "symbols": [], "timeframes": ["D"], "data": []}}


def _supply(tf):
    return aus._script_reads_supply(DEF, aus._script_read_fns("u_own", DEF), ROWS, tf)


def test_the_rule_is_one_on_both_sides():
    assert ssl.own_timeframe_read("D", "D") and ssl.own_timeframe_read("w", "W")
    assert not ssl.own_timeframe_read("W", "D") and not ssl.own_timeframe_read("D", "5") and not ssl.own_timeframe_read("D", None)


def test_a_daily_read_on_daily_bars_is_those_bars():
    reads = _supply("D")
    closes = reads["read"]("|D|close")
    assert closes["v"] == [r["c"] for r in ROWS]
    back = reads["read"]("|D|close|1")["v"]
    assert back[0] is None and back[1:] == [r["c"] for r in ROWS[:-1]]
    sma = reads["read"]("|D|sma(close,10)")["v"]
    assert sma[:9] == [None] * 9
    for i in range(9, len(ROWS)):
        assert abs(sma[i] - sum(r["c"] for r in ROWS[i - 9:i + 1]) / 10) < 1e-9


def test_the_door_sends_back_only_a_lower_timeframe():
    daily = {"sym": "AAPL", "tf": "D"}
    assert sjs.timeframe_problem("indicator({ timeframes: ['D'], outputs: {}, compute(bar) {} })", daily) is None
    assert sjs.timeframe_problem("indicator({ timeframes: ['60'], outputs: {}, compute(bar) {} })", daily) is not None
