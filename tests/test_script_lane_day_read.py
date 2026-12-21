"""⭐⭐ (2026-12-21, set n capability-N134) ``bar.tf('D', 'day' | 'time', k)``: the date of the finished day whose values
``bar.tf('D', src, k)`` reads, in the door's self-check as on the chart (``jsLaneTfDay.test.js``, the browser's twin).

A table of distribution days had the values of 25 finished days and no date for them: the script collected dates from the
chart's own sessions, which a member's 5 minute chart holds five of, and the date column read n/a. The date is read off the
daily bars' own times (``|D|time|raw``, which both hosts answer), so the self-check sees the same dates the chart draws."""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from api.services import script_server_lane as ssl

SRC = ("indicator({ timeframes: ['D'], outputs: { t0: {}, t1: {}, c1: {} }, compute(bar) { "
       "if (bar.isLast) bar.table('t', null, [[bar.tf('D', 'day') ?? 'none'], [bar.tf('D', 'day', 1) ?? 'none'], "
       "[bar.tf('D', 'day', 4) ?? 'none']]); "
       "return { t0: bar.tf('D', 'time'), t1: bar.tf('D', 'time', 1), c1: bar.tf('D', 'close', 1) } } })")


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


def _five_and_days():
    days = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
    daily = [{"t": d, "o": 100 + j, "h": 102 + j, "l": 99 + j, "c": 101 + 1.5 * j, "v": 1000} for j, d in enumerate(days)]
    five = []
    for d in days[2:]:
        base = int(datetime.fromisoformat(d + "T14:30:00").replace(tzinfo=timezone.utc).timestamp())
        five += [{"t": base + 300 * m, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10} for m in range(3)]
    return days, daily, five


def _ms(day):
    return datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp() * 1000.0


def test_the_doors_self_check_reads_the_date_of_each_finished_day(qjs, monkeypatch):
    from api.services import door_self_verify as dsv
    days, daily, five = _five_and_days()
    monkeypatch.setattr(dsv, "daily_supply", lambda a, sym, syms, rows: {"dailyBars": {sym: daily}, "dailyNewestFinal": True})
    reads = dsv.js_daily_supply("NVDA", "5")(five)["reads"]
    r = ssl.run(SRC, five, {}, reads, raw_drawings=True)
    cols = r["columns"]
    # each 5 minute bar of day j reads day j - 1 (the last FINISHED one) and day j - 2 one back
    for i in range(len(five)):
        j = 2 + i // 3
        assert cols["t0"][i] == _ms(days[j - 1]), i
        assert cols["t1"][i] == _ms(days[j - 2]), i
        assert cols["c1"][i] == daily[j - 2]["c"], i          # the date is the day whose close the read gives
    texts = [c["props"]["text"] for d in r["drawings_raw"] if d.get("kind") == "table"
             for c in sorted(d["cells"], key=lambda c: c["row"])]
    assert texts == ["2026-12-17", "2026-12-16", "none"]      # CONTROL: a day the daily bars do not hold has no date


def test_a_check_run_with_no_reads_has_no_date(qjs):
    _days, _daily, five = _five_and_days()
    r = ssl.run(SRC, five, {}, None)
    assert all(v is None for v in r["columns"]["t0"])
