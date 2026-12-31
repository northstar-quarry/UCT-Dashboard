"""(2026-12-30) `bar.session` tells a program the exchange's half days and the sessions next to a holiday: the server's lane (alerts,
scans, backtests) reads what the chart does (`jsLaneSessionCalendar.test.js` holds every day), and the writer is told."""
import datetime as dt

import pytest

from api.services import script_js_conversation as sjc
from api.services import script_server_lane as ssl

SOURCE = ("indicator({ outputs: { h: {}, b: {}, a: {} }, compute(bar) { const s = bar.session; "
          "return { h: s.halfDay ? 1 : 0, b: s.beforeHoliday ? 1 : 0, a: s.afterHoliday ? 1 : 0 } } })")


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_the_server_reads_the_same_calendar():
    days = [dt.date(2026, 12, d) for d in (22, 23, 24, 28, 31)] + [dt.date(2027, 1, 4)]
    bars = [{"o": 1, "h": 1, "l": 1, "c": 1, "v": 1, "t": int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp())}
            for d in days]
    cols = ssl.run(SOURCE, bars)["columns"]
    assert cols["h"] == [0, 0, 1, 0, 0, 0]
    assert cols["b"] == [0, 0, 1, 0, 1, 0]
    assert cols["a"] == [0, 0, 0, 1, 0, 1]


def test_the_writer_is_told_of_the_calendar():
    text = sjc.contract()
    for name in ("`halfDay` (it closes at 13:00)", "`beforeHoliday` and `afterHoliday`"):
        assert name in text
