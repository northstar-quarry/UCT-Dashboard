"""(2026-12-29) A VALUE HANDED TO A HELPER IS THAT CALL'S OWN HISTORY, ON THE SERVER TOO.

``bar.ta.sma(bar.close, 20)`` is what a person writes first. A helper read a series by name, took this bar's number for a
constant and answered the price itself, so an alert or a screen on it fired on noise. The page and the server evaluate the
program through the one ``__sited`` (``prelude.js``); the browser half is ``jsLaneHandedValues.test.js``.
"""
from __future__ import annotations

import math
import statistics

import pytest

pytest.importorskip("quickjs")

from api.services import script_server_lane as ssl

BARS = [{"t": 20240101 + i, "o": c - 1, "h": c + 2, "l": c - 2, "c": c, "v": 1000.0 + (i * 37) % 200}
        for i, c in enumerate(100 + 20 * math.sin(i / 9) + 7 * math.sin(i / 2.3) for i in range(120))]
CLOSE = [b["c"] for b in BARS]


def col(body: str, bars=BARS) -> list:
    return list(ssl.run("indicator({ outputs: { v: {} }, compute(bar) { %s } })" % body, bars)["columns"]["v"])


def test_an_average_of_the_close_is_the_average_worked_out_here():
    got = col("return { v: bar.ta.sma(bar.close, 20) }")
    assert got[:19] == [None] * 19
    for i in range(19, len(BARS)):
        assert got[i] == pytest.approx(statistics.fmean(CLOSE[i - 19:i + 1]))
        assert got[i] != pytest.approx(CLOSE[i])                              # what it answered: the price itself


def test_a_condition_on_it_is_a_condition_and_not_rounding_noise():
    got = [bool(v) for v in col("const a = bar.ta.sma(bar.close, 20); return { v: a !== null && bar.close > a }")]
    assert got[19:] == [CLOSE[i] > statistics.fmean(CLOSE[i - 19:i + 1]) for i in range(19, len(BARS))]
    assert 20 < sum(got) < 90


@pytest.mark.parametrize("value,named", [
    ("bar.ta.roc(bar.close, 10)", "bar.ta.roc('close', 10)"),
    ("bar.ta.rsi(bar.close, 14)", "bar.ta.rsi('close', 14)"),
    ("bar.past(bar.high, 1)", "bar.past('high', 1)"),
    ("bar.close[1]", "bar.past('close', 1)"),
    ("bar.ta.ema(bar.hl2, 9)[2]", "(bar.set('x', bar.ta.ema('hl2', 9)), bar.past('x', 2))"),
    ("bar.ta['wma'](bar.close, 9)", "bar.ta.wma('close', 9)"),
    ("bar.ta.ema(bar.close * 2 - bar.low, 9)", "(bar.set('x', bar.close * 2 - bar.low), bar.ta.ema('x', 9))"),
    ("bar.ta.ema(bar.ta.ema(bar.close, 9), 9)", "(bar.set('x', bar.ta.ema('close', 9)), bar.ta.ema('x', 9))"),
])
def test_a_value_and_its_name_answer_the_same(value, named):
    want = col("return { v: %s }" % named)
    assert sum(v is not None for v in want) > 90 and len(set(want)) > 50
    assert col("return { v: %s }" % value) == want


def test_a_number_of_runs_that_changes_is_refused_by_name():
    with pytest.raises(ssl.ScriptRefused) as exc:
        col("let s = 0; for (let k = 0; k < 1 + bar.index % 3; k++) s += bar.ta.sma(bar.close + k, 4); return { v: s }")
    assert exc.value.guard == "script:helper-value" and "bar.set('x', value)" in exc.value.sentence


def test_a_run_whose_reads_are_supplied_in_rounds_is_the_same_program_in_each():
    source = ("indicator({ symbols: ['SPY'], outputs: { v: {} }, compute(bar) { "
              "return { v: bar.ta.sma(bar.symbol('SPY', 'close'), 5) } } })")
    spy = [50.0 + (i * 7) % 11 for i in range(len(BARS))]
    out = ssl.run(source, BARS, reads={"symbols": ["SPY"], "timeframes": [], "read": lambda key: {"v": list(spy)}})
    assert out["columns"]["v"][4:] == [pytest.approx(statistics.fmean(spy[i - 4:i + 1])) for i in range(4, len(BARS))]
