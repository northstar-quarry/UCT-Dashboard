"""(2026-12-12) YEAR TO DATE ON AN INTRADAY CHART, the Python lane: the daily total as of the last finished day plus today's
part. The twin of ``engine/__tests__/yearToDateIntraday.test.js`` (the same bars, the same sums by hand).

Run ONLY this file:  python -m pytest tests/test_year_to_date_intraday.py -q
"""
from __future__ import annotations

import datetime as dt

from api.services import ast_interpret as ai

S = lambda n: {"type": "series", "name": n}  # noqa: E731
C = lambda n, *a: {"type": "call", "name": n, "args": list(a)}  # noqa: E731
O = lambda n, *a: {"type": "op", "name": n, "args": list(a)}  # noqa: E731, E741
TF = lambda x: {"type": "tf", "value": "D", "args": [x]}  # noqa: E731
NEW_YEAR = O("!=", S("year"), {"type": "offset", "value": 1, "args": [S("year")]})
TOTAL = TF(C("cumSince", S("volume"), NEW_YEAR))
YTD = O("+", O("?:", O("==", TF(S("year")), S("year")), TOTAL, {"type": "num", "value": 0}),
        C("cumSince", S("volume"), S("sessionfirst")))

DAYS = []
_d = dt.date(2023, 11, 1)
while len(DAYS) < 320:
    if _d.weekday() < 5:
        DAYS.append(_d)
    _d += dt.timedelta(days=1)
DAILY = [{"t": d.isoformat(), "o": 10, "h": 12, "l": 9, "c": 11, "v": 100 + i} for i, d in enumerate(DAYS)]
FIRST = DAYS.index(dt.date(2025, 1, 1))
FROM = FIRST - 4
BARS = [{"t": int(dt.datetime(d.year, d.month, d.day, 15, m, tzinfo=dt.timezone.utc).timestamp()),
         "o": 1, "h": 2, "l": 1, "c": 1.5, "v": 7} for d in DAYS[FROM:] for m in (0, 5, 10)]


def through(i):
    return sum(b["v"] for b, d in zip(DAILY[:i + 1], DAYS) if d.year == DAYS[i].year)


def run(tree, daily=DAILY):
    sink: dict = {}
    out = ai.interpret(tree, BARS, {}, None, None, {"tf": "5", "chartClockSink": sink,
                                                    "frames": {"D": {"bars": daily, "symbols": {}, "newestFinal": True}}})
    return list(out), list(sink)


def test_the_daily_total_as_of_the_last_finished_day_and_nothing_named():
    out, said = run(TOTAL)
    assert out == [through(FROM + i // 3 - 1) for i in range(len(BARS))]
    assert said == []


def test_with_todays_part_and_a_fresh_start_on_the_first_session_of_the_year():
    out, _ = run(YTD)
    want = [(0 if FROM + i // 3 == FIRST else through(FROM + i // 3 - 1)) + 7 * (i % 3 + 1) for i in range(len(BARS))]
    assert out[:3] == [None] * 3 and out[3:] == want[3:]


def test_CONTROL_a_daily_history_without_the_event_still_says_why():
    out, said = run(TOTAL, [b for b in DAILY if "2024-02-01" <= b["t"] < "2025-01-01"])
    assert out[:12] == [None] * 12 and "vwap:before-first-anchor" in said
