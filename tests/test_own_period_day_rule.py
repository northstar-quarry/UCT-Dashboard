"""(2026-12-22, three "wrong period" grades on intraday builds) A DAY RULE BELOW A DAY READS THE DAYS.

The contract's rule 27 (a day rule on a chart below a day is judged on finished days) now names a day-named setup
(inside day, tight day) and says an N-day average is read on the days with `bar.tfTa('D', ...)`: the chart's own bars
only time a trigger. The test runs that form on the script sandbox: a 20-day average on 5-minute bars is the 20
finished days and differs from the 20-bar average. Every shape below is this file's own.
"""
from __future__ import annotations

import datetime as dt
import re
from pathlib import Path

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl
from tests.test_door_verify_intraday_history import BARS

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = (ROOT / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")
SAID = ["a day-named setup (inside day, tight day), ",
        " An N-day average is `bar.tfTa('D', ...)`; the chart's bars only time a trigger."]


def rule(n):
    return re.search(rf"^{n}\. .*$", CONTRACT, re.M).group(0)


def test_the_sentences_are_in_rule_27_and_short():
    for part in SAID:
        assert part in rule(27), part
    assert sum(len(p.split()) for p in SAID) < 25
    assert rule(27).startswith("27. A DAY RULE ON A CHART BELOW A DAY IS JUDGED ON FINISHED DAYS.")
    assert "—" not in "".join(SAID)


def _days(last, n=60):
    """`n` sessions ending `last`, each one's close its own month and day (27 November closes at 1127)."""
    out, day = [], last
    while len(out) < n:
        if day.weekday() < 5:
            c = float(day.month * 100 + day.day)
            out.append({"t": day.isoformat(), "o": c, "h": c, "l": c, "c": c, "v": 1})
        day -= dt.timedelta(days=1)
    return out[::-1]


needs_sandbox = pytest.mark.skipif(not ssl.available(), reason="needs the script sandbox")
N_DAY = ("indicator({ name: 'x', pane: 'own', timeframes: ['D'], inputs: {}, "
         "outputs: { daily: { type: 'line', label: '20-day' }, chart: { type: 'line', label: '20-bar' }, "
         "inside: { type: 'line', label: 'Inside day' } }, "
         "compute: function(bar) { var h0 = bar.tf('D', 'high'), h1 = bar.tf('D', 'high', 1); "
         "return { daily: bar.tfTa('D', 'sma', 'close', 20), chart: bar.ta.sma('close', 20), "
         "inside: h0 === null || h1 === null ? null : (h0 < h1 ? 1 : 0) } } })")


@needs_sandbox
def test_RULE_27_an_n_day_average_below_a_day_is_the_days_and_the_charts_bars_give_another_number(monkeypatch):
    days = _days(dt.date(2026, 11, 30))                 # the chart's newest session is the 30th: the 27th is finished
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: days[-cap:] if tf == "D" else BARS[-cap:])
    rows = BARS[-400:]
    cols = ssl.run(N_DAY, rows, **dsv.js_supply(N_DAY, "SPY", "5")(rows))["columns"]
    finished = [d["c"] for d in days[-21:-1]]
    assert cols["daily"][-1] == pytest.approx(sum(finished) / 20)               # 20 finished days, never today's
    five_minute = sum(r["c"] for r in rows[-20:]) / 20
    assert cols["chart"][-1] == pytest.approx(five_minute) and abs(cols["daily"][-1] - five_minute) > 900
    assert cols["inside"][-1] == 0                       # a day's high against the day before's: finished days by `k`
