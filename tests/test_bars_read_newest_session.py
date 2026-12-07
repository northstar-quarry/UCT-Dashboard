"""A SMALL NEWEST-N ASK IS NOT EMPTIED BY OVERNIGHT ROWS (2026-12-07).

Measured on production overnight: `/api/bars/AAPL?tf=5&bars=60` answered 0 bars and MSFT 1, while bars=600 answered
plenty. The store's newest rows were overnight-session rows (20:00-04:00 ET); the read took the newest N of them and
the serve path's session clamp (`_fmt_sqlite_bars`) then dropped them all. The chart's own ~1,152-row ask lost ~90.

`read_newest` now returns the newest N rows that the clamp keeps (it reads deeper while the store has more), and
reports the depth it found as that count:
  RN1 (red first) 60 asked of a store whose newest 80 rows are overnight: 60 in-session rows, the newest ones
  RN2 a store with fewer in-session rows than asked: all of them, and the depth says so (short, as before)
  RN3 a symbol the clamp does not apply to (crypto): its newest N rows, untouched, one read
  RN4 no off-session rows: one read, the same rows as before
  RN5 the read is bounded: a store of only off-session rows is not read without end
"""
from __future__ import annotations

import datetime as _dt
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch

ET = ZoneInfo("America/New_York")


def _et(d, hh, mm):
    return int(_dt.datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def _row(t):
    return (t, 10.0, 10.1, 9.9, 10.0, 100)


DAY = _dt.date(2026, 12, 3)          # a Thursday
NEXT = _dt.date(2026, 12, 4)


def _session(d):
    """5m rows 09:30-15:55 ET (78)."""
    return [_row(_et(d, 9, 30) + i * 300) for i in range(78)]


def _overnight(d, nxt, n=80):
    """`n` 5m rows from 20:00 ET of `d` on (before 04:00 ET of `nxt`)."""
    t0 = _et(d, 20, 0)
    rows = [_row(t0 + i * 300) for i in range(n)]
    assert rows[-1][0] < _et(nxt, 4, 0)
    return rows


class _Store:
    def __init__(self, rows):
        self.rows = sorted(rows)
        self.asks = []

    def get_bars(self, ticker, tf, n):
        self.asks.append(n)
        return self.rows[-n:] if n > 0 else []


@pytest.fixture
def use(monkeypatch):
    def _use(rows):
        st = _Store(rows)
        monkeypatch.setattr(bars_fetch._sqlite, "get_bars", st.get_bars)
        return st
    return _use


def test_rn1_a_small_ask_reads_past_the_overnight_rows(use):
    wed = _dt.date(2026, 12, 2)
    st = use(_session(wed) + _session(DAY) + _overnight(DAY, NEXT))
    rows, depth = bars_fetch.read_newest("AAPL", "5", 60, with_raw=True)
    assert len(rows) == 60 and depth == 60
    assert all(bars_fetch.in_extended_session(r[0]) for r in rows)
    assert rows[-1][0] == _et(DAY, 15, 55)                       # the newest in-session row, and the 59 before it
    assert [r[0] for r in rows] == [r[0] for r in _session(DAY)[-60:]]
    assert len(st.asks) >= 2                                      # it had to read deeper


def test_rn2_a_store_short_of_in_session_rows_says_so(use):
    use(_session(DAY)[:20] + _overnight(DAY, NEXT))
    rows, depth = bars_fetch.read_newest("AAPL", "5", 60, with_raw=True)
    assert len(rows) == 20 and depth == 20


def test_rn3_an_exempt_symbol_is_read_once_and_untouched(use):
    st = use(_session(DAY) + _overnight(DAY, NEXT))
    assert not bars_fetch.session_clamp_applies("X:BTCUSD")
    rows, depth = bars_fetch.read_newest("X:BTCUSD", "5", 60, with_raw=True)
    assert [r[0] for r in rows] == [r[0] for r in _overnight(DAY, NEXT)[-60:]] and depth == 60
    assert st.asks == [60]


def test_rn4_no_off_session_rows_is_one_read(use):
    st = use(_session(_dt.date(2026, 12, 2)) + _session(DAY))
    rows = bars_fetch.read_newest("AAPL", "5", 60)
    assert [r[0] for r in rows] == [r[0] for r in _session(DAY)[-60:]]
    assert st.asks == [60]


def test_rn5_the_deeper_read_is_bounded(use):
    rows = []
    d = _dt.date(2026, 11, 2)
    for k in range(25):                                           # 25 nights of off-session rows only
        day = d + _dt.timedelta(days=k)
        rows += _overnight(day, day + _dt.timedelta(days=1))
    st = use(rows)
    got, depth = bars_fetch.read_newest("AAPL", "5", 60, with_raw=True)
    assert depth == len(got) and len(got) <= 60
    assert len(st.asks) <= 8 and max(st.asks) <= bars_fetch._READ_NEWEST_CAP(60)
