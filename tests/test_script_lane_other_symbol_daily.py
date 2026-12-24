"""⭐⭐ (2026-12-22, community program 825) ANOTHER SYMBOL'S DAILY BARS, WALKED ON AN INTRADAY RUN, ON THE SERVER.

``bar.symbol('ref').series.close[ref.index]`` with QQQ at '1D': ``QQQ|D|<field>|raw`` is one value per daily bar of
QQQ and ``QQQ|D|index|raw`` QQQ's own row of the day each bar is inside, -1 on a day it did not trade
(``scriptColumns.js``, the twin; ``jsLaneOtherSymbolDailySeries.test.js``). Its forming day has a place and no price
(tests/test_alert_raw_daily_walk.py), and an alert that reads another symbol's day AS IT FORMS is still refused by name
(it holds only its own symbol's bars).
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import ast_interpret
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

DAYS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
# QQQ's history starts two days earlier and it did not trade on the 16th: its row numbers are never NVDA's
QQQ_DAYS = ["2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15", "2026-12-17", "2026-12-18"]
OWN = [{"t": d, "o": 100, "h": 102, "l": 99, "c": 101 + j, "v": 1000} for j, d in enumerate(DAYS)]
QQQ = [{"t": d, "o": 600, "h": 612, "l": 590, "c": 601.5 + 3 * j, "v": 5000 + j} for j, d in enumerate(QQQ_DAYS)]
DEF = {"id": "u_byqqq", "compute": {"kind": "script", "source": "x", "timeframes": ["D"], "symbols": ["QQQ"]}}
PORT = """var __dvH = { name: "Shade by QQQ", pane: "own", timeframes: ["D"], symbols: ["QQQ"], reqs: { ref: { tf: "D", sym: "QQQ", gaps: "raw" } } };
globalThis.__dvDef = { name: 'Shade by QQQ', panel: 'separate', params: {},
  outputs: { idx: { type: 'line' }, at: { type: 'line' }, prior: { type: 'line' } },
  resolve: () => ({ ref: { symbol: 'QQQ', timeframe: '1D', gaps: 'raw' } }),
  compute: (bar) => { const r = bar.symbol('ref'), j = r.index;
    return { idx: j, at: j < 0 ? null : r.series.close[j], prior: j < 1 ? null : r.series.close[j - 1] }; } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));"""


def _five(days):
    return [{"t": int(datetime.fromisoformat(d + "T14:30:00").replace(tzinfo=timezone.utc).timestamp()) + 300 * m,
             "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10} for d in days for m in range(2)]


@pytest.fixture()
def store(monkeypatch):
    ast_interpret._TODAY_MEMO.clear()
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in (QQQ if ticker == "QQQ" else OWN)])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: "2026-12-21")


def _supply(bars):
    return aus._script_reads_supply(DEF, {"QQQ|D|close": object(), "|D|close": object()}, bars, "5", "NVDA")


def test_the_key_is_the_charts_spelling():
    assert ssl.parse_read_key("QQQ|D|index|raw") == {"base": "QQQ|D|close", "sym": "QQQ", "tf": "D", "field": "index",
                                                     "back": 0, "raw": True}
    assert ssl.parse_read_key("QQQ|M|close|raw") is None


def test_the_index_is_its_own_row_of_the_day_and_none_on_a_day_it_did_not_trade(store):
    five = _five(DAYS[1:4] + ["2026-12-21"])
    read = _supply(five)["read"]
    assert read("QQQ|D|index|raw")["v"] == [3, 3, -1, -1, 4, 4, 6, 6]        # the 16th has none; today has a place
    assert read("QQQ|D|close|raw")["v"] == [r["c"] for r in QQQ] + [None]    # and no price: each bar's own is the program's
    assert read("QQQ|D|time|raw")["v"][0] == datetime(2026, 12, 10, tzinfo=timezone.utc).timestamp() * 1000.0
    assert read("|D|index|raw")["v"] == [1, 1, 2, 2, 3, 3, 5, 5]              # CONTROL: the chart symbol's own rows, today's too


def test_a_later_day_never_moves_an_earlier_bar(store, monkeypatch):
    five = _five(DAYS[3:] + ["2026-12-21"])
    before = _supply(five)["read"]("QQQ|D|index|raw")["v"]
    spiked = [dict(r) for r in QQQ[:-1]] + [dict(QQQ[-1], c=9999.0)]
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: spiked if ticker == "QQQ" else OWN)
    read = _supply(five)["read"]
    assert read("QQQ|D|index|raw")["v"] == before
    assert read("QQQ|D|close|raw")["v"][:5] == [r["c"] for r in QQQ[:5]]


def test_a_program_walks_the_other_symbols_days(store):
    pytest.importorskip("quickjs")
    days = DAYS[1:] + ["2026-12-21"]                                         # today's bars: no finished row, so -1
    five = _five(days)
    real = _supply(five)["read"]
    rows = [QQQ_DAYS.index(d) if d in QQQ_DAYS else -1 for d in days for _ in range(2)]
    close = [None if j < 0 else QQQ[j]["c"] for j in rows]
    # the scalar reads are the formula lane's (held elsewhere): the close of the day, none where QQQ did not trade
    supply = dict(_supply(five), read=lambda k: real(k) if k.endswith("|raw") else {"v": list(close)})
    cols = ssl.run(PORT, five, {}, supply)["columns"]
    assert cols["idx"] == rows
    assert cols["at"] == close
    assert cols["prior"] == [None if j < 1 else QQQ[j - 1]["c"] for j in rows]


def test_an_undeclared_symbols_days_are_refused_never_the_charts_own(store, monkeypatch):
    five = _five(DAYS[1:])
    got = aus._script_reads_supply(DEF, {"|D|close": object()}, five, "5", "NVDA")["read"]("QQQ|D|close|raw")
    assert got["guard"] == ssl.GUARD_READS_UNDECLARED
    monkeypatch.setattr(dsv, "daily_supply", lambda a, sym, syms, rows: {"dailyBars": {sym: OWN}, "dailyNewestFinal": True})
    got = dsv.js_daily_supply("NVDA", "5")(five)["reads"]["read"]("QQQ|D|close|raw")
    assert got["guard"] == ssl.GUARD_READS_UNDECLARED


def test_an_alert_that_reads_its_day_as_it_forms_is_still_refused_by_name(store):
    """The array adds no way round it: the accessor reads the day's own close first, and that read is not in hand."""
    five = _five(DAYS[1:])
    fns = aus._script_read_fns("u_byqqq", DEF)
    said = aus._script_reads_supply(DEF, fns, five, "5", "NVDA")["read"]("QQQ|D|close|now")
    assert said["guard"] == ads.NOT_FINISHED and "QQQ" in said["message"]
